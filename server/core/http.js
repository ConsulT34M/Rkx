import express from 'express';
import os from 'node:os';
import { inboxWidgetUrl } from '../identity/identity-service.js';

export const route = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
export const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

export function configureHttp(app, { origin, port }) {
  // 실제 접속 IP(req.ip)를 읽을 때 믿을 리버스 프록시 홉 수. .env의 TRUST_PROXY로 바꾼다.
  // 값이 없으면 현재 배포 구성(프록시 2단)에 맞춘 2를 쓴다. 프록시 없이 직접 받으면 0을 넣는다.
  const trustProxy = (process.env.TRUST_PROXY || '').trim();
  app.set('trust proxy', trustProxy === '' ? 2 : /^\d+$/.test(trustProxy) ? Number(trustProxy)
    : trustProxy === 'true' ? true : trustProxy === 'false' ? false : trustProxy);

  const allowedOrigins = new Set([new URL(origin).origin]);
  for (const configured of (process.env.APP_ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean)) {
    const url = new URL(configured);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
        (process.env.NODE_ENV === 'production' && url.protocol !== 'https:')) throw new Error('APP_ALLOWED_ORIGINS 설정이 올바르지 않습니다.');
    allowedOrigins.add(url.origin);
  }
  if (process.env.NODE_ENV !== 'production') {
    allowedOrigins.add(`http://localhost:${port}`);
    allowedOrigins.add(`http://127.0.0.1:${port}`);
    for (const addresses of Object.values(os.networkInterfaces())) {
      for (const address of addresses || []) {
        if (address.family === 'IPv4' && !address.internal &&
            (/^10\./.test(address.address) || /^192\.168\./.test(address.address) || /^172\.(1[6-9]|2\d|3[01])\./.test(address.address))) {
          allowedOrigins.add(`http://${address.address}:${port}`);
        }
      }
    }
  }

  const inboxWidget = inboxWidgetUrl();
  const frameSources = inboxWidget ? `'self' ${inboxWidget.origin}` : "'self'";
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', `default-src 'self'; connect-src 'self' https://api.openai.com; img-src 'self' data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; base-uri 'self'; frame-ancestors 'none'; frame-src ${frameSources};`);
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // 본인확인 경로는 신분증·얼굴 이미지를 base64 로 싣는다. 가입 경로(/api/signup/identity)도
  // 같은 본문을 보내므로 같은 한도를 적용한다 — 전에는 아래 64kb 에 걸려 실제 사진이 413 이 났다.
  ['/api/identity', '/api/signup/identity'].forEach(prefix =>
    app.use(prefix, express.json({ limit: '7mb', verify: (req, _res, buffer) => { req.rawBody = buffer; } })));
  app.use(express.json({ limit: '64kb', verify: (req, _res, buffer) => { req.rawBody = buffer; } }));
  const callbackPaths = new Set(['/identity/callback', '/identity/ijinfo-callback', '/partner/status-callback', '/partner/chat-callback']);
  app.use('/api', (req, res, next) => {
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && !callbackPaths.has(req.path)) {
      const sentOrigin = req.get('origin');
      if (sentOrigin && !allowedOrigins.has(sentOrigin)) return res.status(403).json({ error: '요청 출처가 올바르지 않습니다.' });
      if (!sentOrigin && req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({ error: '요청 출처가 올바르지 않습니다.' });
    }
    next();
  });
}
