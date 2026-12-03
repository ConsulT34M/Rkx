import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('../../public/', import.meta.url));

const legacyFiles = {
  'shared': ['/core.js', '/app.js', '/style.css', '/extras.css'],
  'features/home': ['/app-promo.css'],
  'features/auth': ['/auth.js', '/captcha.js', '/captcha.css'],
  'features/identity': ['/identity.js', '/identity.css', '/identity.html'],
  'features/support': ['/support.js', '/support.css', '/support-icons.svg', '/chat.js', '/consult.js'],
  'features/market': ['/market.js', '/market.css'],
  'features/trading': ['/trading.js', '/trading.css', '/demo-math.js'],
  'features/admin': ['/admin.js'],
  'features/partner': ['/partner.js'],
};

export function mountPublicFiles(app) {
  app.use(express.static(publicDir));
  for (const [folder, urls] of Object.entries(legacyFiles)) {
    app.get(urls, (req, res) => res.redirect(307, '/' + folder + req.originalUrl));
  }
  app.get('*', (_req, res) => res.sendFile(path.join(publicDir, 'index.html')));
}
