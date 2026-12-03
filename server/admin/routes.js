import { pool, logAccess } from '../core/database.js';
import { route, clean } from '../core/http.js';
import { requireUser, role } from '../auth/session.js';
import { expireSignupRequests } from '../auth/signup-routes.js';

function maskName(value) { return value.length <= 1 ? '*' : `${value[0]}${'*'.repeat(Math.min(value.length - 1, 3))}`; }
function maskEmail(value) { const [local, domain] = value.split('@'); return `${local.slice(0, 2)}***@${domain}`; }
function maskPhone(value) { return value ? value.replace(/\d(?=\d{4})/g, '*') : '미등록'; }

export function mountAdminRoutes(app) {
  app.get('/api/admin/overview', requireUser, role('admin'), route(async (req, res) => {
    await expireSignupRequests(pool);
    const [[users]] = await pool.execute("SELECT COUNT(*) total FROM users WHERE role='customer'");
    const [[tickets]] = await pool.execute("SELECT COUNT(*) total,SUM(status='received') received FROM tickets");
    const [members] = await pool.execute("SELECT id,customer_key,name,email,phone,identity_status,created_at FROM users WHERE role='customer' ORDER BY id DESC LIMIT 100");
    const [signups] = await pool.execute('SELECT id,name,email,status,created_at,completed_at FROM signup_requests ORDER BY id DESC LIMIT 100');
    const [recent] = await pool.execute('SELECT t.receipt_number,t.type,t.status,t.partner_status,t.assignment_kind,t.created_at,u.customer_key FROM tickets t JOIN users u ON u.id=t.user_id ORDER BY t.id DESC LIMIT 100');
    await logAccess(req, 'view', 'admin_overview');
    const [accessLogs] = await pool.execute('SELECT action,target_type,target_id,created_at FROM access_logs WHERE actor_user_id=? ORDER BY id DESC LIMIT 10', [req.user.id]);
    res.json({ users, tickets, members: members.map(u => ({ ...u, name: maskName(u.name), email: maskEmail(u.email), phone: maskPhone(u.phone) })), signups: signups.map(s => ({ ...s, name: maskName(s.name), email: maskEmail(s.email) })), recent, accessLogs });
  }));
  app.get('/api/admin/search', requireUser, role('admin'), route(async (req, res) => {
    const kind = req.query.kind, key = clean(req.query.key, 80);
    if (!['member', 'signup', 'ticket'].includes(kind) || !key) return res.status(400).json({ error: '조회 종류와 번호를 확인해 주세요.' });
    let record;
    if (kind === 'member') {
      if (!/^[A-Za-z0-9-]{1,32}$/.test(key)) return res.status(400).json({ error: '회원번호 형식을 확인해 주세요.' });
      [[record]] = await pool.execute("SELECT customer_key,name,email,phone,identity_status,created_at FROM users WHERE role='customer' AND customer_key=?", [key]);
      if (record) record = { ...record, name: maskName(record.name), email: maskEmail(record.email), phone: maskPhone(record.phone) };
    } else if (kind === 'signup') {
      if (!/^\d{1,20}$/.test(key)) return res.status(400).json({ error: '가입 신청번호 형식을 확인해 주세요.' });
      [[record]] = await pool.execute('SELECT id,name,email,status,created_at,completed_at FROM signup_requests WHERE id=?', [key]);
      if (record) record = { ...record, name: maskName(record.name), email: maskEmail(record.email) };
    } else {
      if (!/^[A-Z0-9-]{1,32}$/.test(key)) return res.status(400).json({ error: '접수번호 형식을 확인해 주세요.' });
      [[record]] = await pool.execute('SELECT t.receipt_number,t.type,t.category,t.status,t.partner_status,t.partner_reference,t.created_at,u.customer_key FROM tickets t JOIN users u ON u.id=t.user_id WHERE t.receipt_number=?', [key]);
    }
    await logAccess(req, 'search', `admin_${kind}`);
    res.json({ kind, record: record || null });
  }));
  app.get('/api/admin/export', requireUser, role('admin'), route(async (req, res) => {
    const [rows] = await pool.execute("SELECT customer_key,name,email,phone,identity_status,created_at FROM users WHERE role='customer' ORDER BY id DESC LIMIT 1000");
    await logAccess(req, 'download', 'masked_members');
    const csvCell = value => `"${String(value ?? '').replace(/^[=+\-@]/, "'$&").replaceAll('"', '""')}"`;
    const csv = ['고객키,이름(마스킹),이메일(마스킹),연락처(마스킹),본인확인,가입일', ...rows.map(row => [row.customer_key,maskName(row.name),maskEmail(row.email),maskPhone(row.phone),row.identity_status,row.created_at].map(csvCell).join(','))].join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="rkx-masked-members.csv"');
    res.send(`\uFEFF${csv}`);
  }));
}
