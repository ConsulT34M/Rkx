import 'dotenv/config';
import express from 'express';
import { pool } from './server/core/database.js';
import { configureHttp, route } from './server/core/http.js';
import { mountPublicFiles } from './server/core/public-files.js';
import { requireUser, role } from './server/auth/session.js';
import { limited, mountAuthRoutes } from './server/auth/routes.js';
import { mountSignupRoutes } from './server/auth/signup-routes.js';
import { mountIdentityRoutes } from './server/identity/identity-routes.js';
import { mountSupportRoutes } from './server/support/routes.js';
import { MkChatError } from './server/support/mk-chat.js';
import { mountPartnerRoutes } from './server/partner/routes.js';
import { mountAdminRoutes } from './server/admin/routes.js';
import { getBtcPrice, mountMarketRoutes } from './server/market/routes.js';
import { mountDemoTrading } from './server/trading/demo-trading.js';

const app = express();
const origin = process.env.APP_ORIGIN || 'http://localhost:3000';
const port = Number(process.env.PORT || 3000);

configureHttp(app, { origin, port });
mountAuthRoutes(app);
mountSignupRoutes(app, { pool, route, limited });
mountIdentityRoutes(app, { pool, requireUser, role, route, limited });
mountSupportRoutes(app);
mountPartnerRoutes(app);
mountAdminRoutes(app);
mountMarketRoutes(app);
mountDemoTrading(app, { pool, requireUser, role, route, getPrice: getBtcPrice });

app.get('/api/health', route(async (_req, res) => { await pool.query('SELECT 1'); res.json({ ok: true }); }));
mountPublicFiles(app);
app.use((error, _req, res, _next) => {
  if (error instanceof MkChatError) return res.status(error.status).json({ error: error.message });
  console.error(error);
  res.status(error.type === 'entity.too.large' ? 413 : 500).json({ error: error.type === 'entity.too.large' ? '파일 크기가 제한을 초과했습니다.' : '서버 오류가 발생했습니다.' });
});

app.listen(port, () => console.log(`RKX running at ${origin}`));
