import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { pool } from '../core/database.js';
import { route, clean } from '../core/http.js';
import { currentUser, login, logout } from './session.js';
import { expireSignupRequests } from './signup-routes.js';
import { captchaEnabledFromEnv, captchaNeeded, createCaptcha, validCaptchaId, verifyCaptchaAnswer } from './captcha.js';
import { ensureDemoWallet } from '../trading/demo-trading.js';

const recentAttempts = new Map();
const recentCaptchaRequests = new Map();
const unknownLoginFailures = new Map();

const captchaEnabled = captchaEnabledFromEnv(process.env.CAPTCHA_ENABLED);
const captchaRequired = attempts => captchaNeeded(attempts, captchaEnabled);
const captchaApiUrl = (process.env.CERN_CAPTCHA_API_URL || '').trim().replace(/\/+$/, '');
if (captchaEnabled && captchaApiUrl) {
  const url = new URL(captchaApiUrl);
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
    throw new Error('CERN_CAPTCHA_API_URL은 HTTPS 또는 로컬 HTTP 주소여야 합니다.');
  }
}

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const validEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 190;

export function limited(req, res, next) {
  // 로그인 시도와 회원가입의 각 인증 단계를 같은 IP 한도에 합산하지 않는다.
  const key = `${req.ip}:${req.path}`, now = Date.now();
  const attempts = (recentAttempts.get(key) || []).filter(time => now - time < 15 * 60 * 1000);
  if (attempts.length >= 20) {
    const retryAfter = Math.max(1, Math.ceil((15 * 60 * 1000 - (now - attempts[0])) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({ error: `요청이 많아 ${Math.ceil(retryAfter / 60)}분 후 다시 시도할 수 있습니다.` });
  }
  attempts.push(now); recentAttempts.set(key, attempts); next();
}

function limitedCaptcha(req, res, next) {
  const key = req.ip, now = Date.now();
  const requests = (recentCaptchaRequests.get(key) || []).filter(time => now - time < 15 * 60 * 1000);
  if (requests.length >= 60) return res.status(429).json({ error: 'CAPTCHA 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' });
  requests.push(now);
  recentCaptchaRequests.set(key, requests);
  if (recentCaptchaRequests.size > 5000) recentCaptchaRequests.delete(recentCaptchaRequests.keys().next().value);
  next();
}

function unknownFailureCount(email) {
  const key = sha256(email), record = unknownLoginFailures.get(key);
  if (!record) return 0;
  if (Date.now() - record.at < 30 * 60 * 1000) return record.count;
  unknownLoginFailures.delete(key);
  return 0;
}
function recordUnknownFailure(email) {
  if (unknownLoginFailures.size > 5000) {
    for (const [key, record] of unknownLoginFailures) {
      if (Date.now() - record.at >= 30 * 60 * 1000) unknownLoginFailures.delete(key);
    }
    if (unknownLoginFailures.size > 5000) unknownLoginFailures.delete(unknownLoginFailures.keys().next().value);
  }
  unknownLoginFailures.set(sha256(email), { count: Math.min(2, unknownFailureCount(email) + 1), at: Date.now() });
  return unknownFailureCount(email);
}
async function captchaGate(req, res, attempts) {
  if (!captchaRequired(attempts)) return true;
  if (!captchaApiUrl) {
    res.status(503).json({ error: 'CAPTCHA 설정이 필요합니다. 관리자에게 문의해 주세요.', captchaRequired: true });
    return false;
  }
  const id = clean(req.body.captchaId, 36), answer = clean(req.body.captchaAnswer, 16);
  if (!validCaptchaId(id) || !answer) {
    res.status(403).json({ error: '이미지의 문자를 입력해 주세요.', captchaRequired: true });
    return false;
  }
  try {
    const verified = await verifyCaptchaAnswer({ baseUrl: captchaApiUrl, id, answer });
    if (verified) return true;
    res.status(403).json({ error: '문자가 틀렸거나 유효시간이 지났습니다. 새 이미지로 다시 시도해 주세요.', captchaRequired: true });
  } catch {
    res.status(502).json({ error: 'CAPTCHA 검증 서비스에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.', captchaRequired: true });
  }
  return false;
}

async function currentUserById(id) {
  const [[user]] = await pool.execute('SELECT id,customer_key,name,email,phone,role,identity_status FROM users WHERE id=?', [id]);
  return user;
}

export function mountAuthRoutes(app) {
  setInterval(() => expireSignupRequests(pool).catch(error => console.error('signup expiry:', error.message)), 60 * 60 * 1000).unref();
  setInterval(() => pool.execute('DELETE FROM sessions WHERE expires_at<=NOW()').catch(error => console.error('session expiry:', error.message)), 60 * 60 * 1000).unref();

  app.post('/api/auth/login', limited, route(async (req, res) => {
    const email = clean(req.body.email, 190).toLowerCase(), password = req.body.password;
    if (!validEmail(email) || typeof password !== 'string') return res.status(400).json({ error: '아이디와 비밀번호를 확인해 주세요.' });
    const [[user]] = await pool.execute('SELECT id,role,password_hash,failed_login_attempts FROM users WHERE email=?', [email]);
    if (!user) {
      if (!await captchaGate(req, res, unknownFailureCount(email))) return;
      const attempts = recordUnknownFailure(email);
      return res.status(401).json({ error: '아이디 또는 비밀번호가 올바르지 않습니다.', captchaRequired: captchaRequired(attempts) });
    }
    if (!await captchaGate(req, res, user.failed_login_attempts)) return;
    if (!await bcrypt.compare(password, user.password_hash)) {
      await pool.execute('UPDATE users SET failed_login_attempts=LEAST(failed_login_attempts+1,2) WHERE id=?', [user.id]);
      const [[updated]] = await pool.execute('SELECT failed_login_attempts FROM users WHERE id=?', [user.id]);
      return res.status(401).json({ error: '아이디 또는 비밀번호가 올바르지 않습니다.', captchaRequired: captchaRequired(updated.failed_login_attempts) });
    }
    await pool.execute('UPDATE users SET failed_login_attempts=0 WHERE id=?', [user.id]);
    if (user.role === 'customer') await ensureDemoWallet(pool, user.id);
    await login(res, user.id);
    res.json({ user: await currentUserById(user.id) });
  }));

  app.get('/api/auth/me', route(async (req, res) => res.json({ user: await currentUser(req) })));
  app.post('/api/auth/logout', route(logout));

  app.get('/api/public-config', (_req, res) => {
    const phone = process.env.MK_PHONE_NUMBER || '';
    res.json({ partnerPhone: /^[0-9+\-]{8,20}$/.test(phone) ? phone : null, captchaEnabled, captchaAvailable: captchaEnabled && Boolean(captchaApiUrl) });
  });
  app.get('/api/captcha', limitedCaptcha, route(async (_req, res) => {
    if (!captchaEnabled) return res.status(404).json({ error: 'CAPTCHA가 비활성화되어 있습니다.' });
    if (!captchaApiUrl) return res.status(503).json({ error: 'CAPTCHA 설정이 필요합니다.' });
    try {
      res.json(await createCaptcha({ baseUrl: captchaApiUrl }));
    } catch {
      res.status(502).json({ error: 'CAPTCHA 이미지를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.' });
    }
  }));
  app.get('/api/captcha/audio/:id', limitedCaptcha, route(async (req, res) => {
    if (!captchaEnabled) return res.status(404).end();
    if (!captchaApiUrl) return res.status(503).end();
    if (!validCaptchaId(req.params.id)) return res.status(400).end();
    try {
      const response = await fetch(`${captchaApiUrl}/captcha/audio/${req.params.id}`, { signal: AbortSignal.timeout(6000) });
      if (response.status === 404) return res.status(404).end();
      if (!response.ok || Number(response.headers.get('content-length') || 0) > 1000000) return res.status(502).end();
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > 1000000) return res.status(502).end();
      res.type('audio/mpeg').send(bytes);
    } catch { res.status(502).end(); }
  }));
}
