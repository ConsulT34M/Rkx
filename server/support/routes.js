import crypto from 'node:crypto';
import { pool } from '../core/database.js';
import { route, clean } from '../core/http.js';
import { requireUser, role } from '../auth/session.js';
import { createMkChat, isUuid } from './mk-chat.js';
import { supportRoutes } from './support-routes.js';

const receiptNumber = () => `RKX-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
function approvedPartnerUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || (process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname));
  } catch { return false; }
}

function signed(req, secret) {
  const signature = req.get('x-rkx-signature') || '';
  if (!secret || !/^[a-f0-9]{64}$/.test(signature) || !req.rawBody) return false;
  const expected = crypto.createHmac('sha256', secret).update(req.rawBody).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

async function forwardToMk(url, body) {
  if (!approvedPartnerUrl(url) || !process.env.MK_WEBHOOK_SECRET) return 'not_configured';
  const payload = JSON.stringify(body);
  const signature = crypto.createHmac('sha256', process.env.MK_WEBHOOK_SECRET).update(payload).digest('hex');
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RKX-Signature': signature }, body: payload, signal: AbortSignal.timeout(8000) });
    return response.ok ? 'sent' : 'failed';
  } catch { return 'failed'; }
}

export function mountSupportRoutes(app) {
  const mkChat = createMkChat(pool);
  app.use('/api/support', requireUser, role('customer'), supportRoutes(mkChat, route));

  app.post('/api/tickets', requireUser, role('customer'), route(async (req, res) => {
    const type = req.body.type, subject = clean(req.body.subject, 160), description = clean(req.body.description, 3000);
    const category = clean(req.body.category, 40), requestId = clean(req.body.requestId, 36).toLowerCase();
    const preferredTime = clean(req.body.preferredTime, 100), recordingConsent = type === 'phone' && req.body.recordingConsent === true;
    if (!['consultation', 'phone'].includes(type) || !['market', 'account', 'service', 'other'].includes(category) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId) ||
        subject.length < 3 || description.length < 10 || (type === 'phone' && !preferredTime)) return res.status(400).json({ error: '상담 내용을 확인해 주세요.' });
    if (type === 'phone' && !req.user.phone) return res.status(400).json({ error: '전화 상담은 본인확인 화면에서 연락처를 먼저 등록해 주세요.' });
    const [[existing]] = await pool.execute('SELECT receipt_number,partner_status FROM tickets WHERE user_id=? AND client_request_id=?', [req.user.id, requestId]);
    if (existing) return res.json({ receiptNumber: existing.receipt_number, partnerStatus: existing.partner_status });
    const receipt = receiptNumber();
    let insert;
    try {
      [insert] = await pool.execute('INSERT INTO tickets (receipt_number,user_id,type,category,client_request_id,subject,description,preferred_time,recording_consent) VALUES (?,?,?,?,?,?,?,?,?)', [receipt, req.user.id, type, category, requestId, subject, description, preferredTime || null, recordingConsent]);
    } catch (error) {
      if (error.code !== 'ER_DUP_ENTRY') throw error;
      const [[duplicate]] = await pool.execute('SELECT receipt_number,partner_status FROM tickets WHERE user_id=? AND client_request_id=?', [req.user.id, requestId]);
      if (duplicate) return res.json({ receiptNumber: duplicate.receipt_number, partnerStatus: duplicate.partner_status });
      return res.status(409).json({ error: '이미 사용된 요청번호입니다.' });
    }
    const event = { event: 'ticket.created', receiptNumber: receipt, customerKey: req.user.customer_key, type, category };
    if (type === 'phone') { event.phone = req.user.phone; event.preferredTime = preferredTime; event.recordingConsent = recordingConsent; }
    else { event.subject = subject; event.description = description; }
    const partnerStatus = await forwardToMk(process.env.MK_WEBHOOK_URL, event);
    await pool.execute('UPDATE tickets SET partner_status=? WHERE id=?', [partnerStatus, insert.insertId]);
    res.status(201).json({ receiptNumber: receipt, partnerStatus });
  }));
  app.get('/api/tickets', requireUser, role('customer'), route(async (req, res) => {
    const [tickets] = await pool.execute('SELECT receipt_number,type,category,subject,status,partner_status,assignment_kind,recording_consent,created_at FROM tickets WHERE user_id=? ORDER BY id DESC LIMIT 100', [req.user.id]);
    res.json({ tickets });
  }));
  app.post('/api/partner/status-callback', route(async (req, res) => {
    if (!signed(req, process.env.MK_WEBHOOK_SECRET)) return res.status(401).end();
    const receipt = clean(req.body.receiptNumber, 32), status = req.body.status, assignment = req.body.assignmentKind;
    if (!receipt || !['received','in_progress','completed'].includes(status) || (assignment != null && !['ai','counselor'].includes(assignment))) return res.status(400).end();
    const [result] = await pool.execute('UPDATE tickets SET status=?,assignment_kind=? WHERE receipt_number=?', [status, assignment || null, receipt]);
    res.status(result.affectedRows ? 200 : 404).json({ ok: !!result.affectedRows });
  }));

  app.get('/api/chat', requireUser, role('customer'), route(async (req, res) => {
    if (mkChat) return res.json(await mkChat.read(req.user.id));
    const [rows] = await pool.execute('SELECT id,sender,body,created_at FROM chat_messages WHERE user_id=? ORDER BY id DESC LIMIT 100', [req.user.id]);
    res.json({ messages: rows.reverse() });
  }));
  app.post('/api/chat', requireUser, role('customer'), route(async (req, res) => {
    const body = clean(req.body.body, 2000);
    if (!body) return res.status(400).json({ error: '메시지를 입력해 주세요.' });
    if (mkChat) {
      const { caseId, clientMessageId = crypto.randomUUID() } = req.body;
      if (!isUuid(clientMessageId) || (caseId != null && !isUuid(caseId))) return res.status(400).json({ error: '채팅 요청 번호를 확인해 주세요.' });
      await mkChat.send(req.user.id, caseId, clientMessageId, body);
      return res.status(201).json({ partnerStatus: 'sent' });
    }
    const [insert] = await pool.execute("INSERT INTO chat_messages (user_id,sender,body) VALUES (?,'customer',?)", [req.user.id, body]);
    const partnerStatus = await forwardToMk(process.env.MK_CHAT_WEBHOOK_URL, { event: 'chat.message', customerKey: req.user.customer_key, messageId: insert.insertId, body });
    await pool.execute('UPDATE chat_messages SET partner_status=? WHERE id=?', [partnerStatus, insert.insertId]);
    res.status(201).json({ partnerStatus });
  }));
  app.post('/api/chat/open', requireUser, role('customer'), route(async (req, res) => {
    const caseId = req.body?.caseId;
    if (!mkChat || (caseId != null && !isUuid(caseId))) return res.status(400).json({ error: '상담방을 다시 확인해 주세요.' });
    res.json({ caseId: await mkChat.open(req.user.id, caseId) });
  }));
  app.post('/api/partner/chat-callback', route(async (req, res) => {
    if (!signed(req, process.env.MK_WEBHOOK_SECRET)) return res.status(401).end();
    const key = clean(req.body.customerKey, 32), body = clean(req.body.body, 2000);
    if (!key || !body) return res.status(400).end();
    const [[user]] = await pool.execute("SELECT id FROM users WHERE customer_key=? AND role='customer'", [key]);
    if (!user) return res.status(404).end();
    await pool.execute("INSERT INTO chat_messages (user_id,sender,body,partner_status) VALUES (?,'partner',?,'sent')", [user.id, body]);
    res.json({ ok: true });
  }));
}
