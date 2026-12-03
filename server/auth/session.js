import crypto from 'node:crypto';
import { pool } from '../core/database.js';
import { route } from '../core/http.js';

const cookieName = 'rkx_session';
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function cookies(req) {
  return Object.fromEntries((req.get('cookie') || '').split(';').map(part => part.trim().split(/=(.*)/s).slice(0, 2)).filter(([key]) => key));
}
function setCookie(res, value, maxAge) {
  res.cookie(cookieName, value, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge });
}

export async function currentUser(req) {
  const token = cookies(req)[cookieName];
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const [[user]] = await pool.execute('SELECT u.id,u.customer_key,u.name,u.email,u.phone,u.role,u.identity_status FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>NOW()', [sha256(token)]);
  if (!user) return null;
  const [renewed] = await pool.execute('UPDATE sessions SET expires_at=DATE_ADD(NOW(), INTERVAL 30 MINUTE) WHERE token_hash=? AND expires_at>NOW()', [sha256(token)]);
  if (!renewed.affectedRows) {
    const [[stillValid]] = await pool.execute('SELECT 1 AS valid FROM sessions WHERE token_hash=? AND expires_at>NOW()', [sha256(token)]);
    if (!stillValid) return null;
  }
  return user;
}

export const requireUser = route(async (req, res, next) => {
  req.user = await currentUser(req);
  if (!req.user) return res.status(401).json({ error: '로그인이 필요합니다.' });
  next();
});

export const role = expected => (req, res, next) => req.user.role === expected ? next() : res.status(403).json({ error: '접근 권한이 없습니다.' });

export async function login(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await pool.execute('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,DATE_ADD(NOW(), INTERVAL 30 MINUTE))', [sha256(token), userId]);
  setCookie(res, token, 7 * 24 * 60 * 60 * 1000);
}

export async function logout(req, res) {
  const token = cookies(req)[cookieName];
  if (token) await pool.execute('DELETE FROM sessions WHERE token_hash=?', [sha256(token)]);
  setCookie(res, '', 0); res.json({ ok: true });
}
