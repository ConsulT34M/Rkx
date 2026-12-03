import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pool, logAccess } from '../core/database.js';
import { route, clean } from '../core/http.js';
import { requireUser, role } from '../auth/session.js';

import { fileURLToPath } from 'node:url';
const recordingDir = fileURLToPath(new URL('../../uploads/recordings/', import.meta.url));

async function purgeExpiredRecordings() {
  const [expired] = await pool.execute('SELECT id,file_name FROM recordings WHERE deleted_at IS NULL AND retention_until<=NOW() LIMIT 100');
  for (const recording of expired) {
    await fs.unlink(path.join(recordingDir, recording.file_name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    const [updated] = await pool.execute('UPDATE recordings SET deleted_at=NOW() WHERE id=? AND deleted_at IS NULL', [recording.id]);
    if (updated.affectedRows) await pool.execute("INSERT INTO recording_events (recording_id,actor_user_id,action) VALUES (?,NULL,'deleted')", [recording.id]);
  }
}

const retentionDays = Number(process.env.RECORDING_RETENTION_DAYS || 0);
const rawAudio = express.raw({ type: ['audio/wav','audio/x-wav','audio/webm','audio/mpeg','audio/mp4'], limit: '10mb' });

export function mountPartnerRoutes(app) {
  // This portal simulates the entrusted counselor. Production delivery uses the signed MK callbacks above.
  app.get('/api/partner/overview', requireUser, role('partner'), route(async (req, res) => {
    await logAccess(req, 'view', 'partner_tickets');
    const [tickets] = await pool.execute("SELECT t.id,t.receipt_number,t.type,t.subject,t.description,t.preferred_time,t.recording_consent,t.status,t.assignment_kind,t.created_at,u.customer_key,u.name,IF(t.type='phone',u.phone,NULL) phone FROM tickets t JOIN users u ON u.id=t.user_id ORDER BY t.id DESC LIMIT 100");
    const [chats] = await pool.execute('SELECT u.id,u.customer_key,u.name,MAX(m.created_at) last_at FROM chat_messages m JOIN users u ON u.id=m.user_id GROUP BY u.id,u.customer_key,u.name ORDER BY last_at DESC LIMIT 50');
    res.json({ tickets, chats });
  }));
  app.patch('/api/partner/tickets/:id', requireUser, role('partner'), route(async (req, res) => {
    const status = req.body.status, assignment = req.body.assignmentKind;
    if (!['received','in_progress','completed'].includes(status) || (assignment != null && !['ai','counselor'].includes(assignment))) return res.status(400).json({ error: '상태가 올바르지 않습니다.' });
    const [result] = await pool.execute('UPDATE tickets SET status=?,assignment_kind=? WHERE id=?', [status, assignment || null, req.params.id]);
    if (!result.affectedRows) return res.status(404).json({ error: '상담을 찾을 수 없습니다.' });
    res.json({ ok: true });
  }));
  app.get('/api/partner/chat/:userId', requireUser, role('partner'), route(async (req, res) => {
    const [messages] = await pool.execute('SELECT id,sender,body,created_at FROM chat_messages WHERE user_id=? ORDER BY id DESC LIMIT 100', [req.params.userId]);
    await logAccess(req, 'view', 'chat', String(req.params.userId));
    res.json({ messages: messages.reverse() });
  }));
  app.post('/api/partner/chat/:userId', requireUser, role('partner'), route(async (req, res) => {
    const body = clean(req.body.body, 2000);
    if (!body) return res.status(400).json({ error: '메시지를 입력해 주세요.' });
    const [[user]] = await pool.execute("SELECT id FROM users WHERE id=? AND role='customer'", [req.params.userId]);
    if (!user) return res.status(404).json({ error: '고객을 찾을 수 없습니다.' });
    await pool.execute("INSERT INTO chat_messages (user_id,sender,body,partner_status) VALUES (?,'partner',?,'sent')", [user.id, body]);
    res.status(201).json({ ok: true });
  }));

  app.post('/api/partner/recordings/:ticketId', requireUser, role('partner'), rawAudio, route(async (req, res) => {
    if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) return res.status(503).json({ error: '녹취 보관기간 설정이 필요합니다.' });
    if (!Buffer.isBuffer(req.body) || req.body.length < 100 || req.body.length > 10 * 1024 * 1024) return res.status(400).json({ error: '10MB 이하의 오디오 파일을 선택해 주세요.' });
    const [[ticket]] = await pool.execute("SELECT id FROM tickets WHERE id=? AND type='phone' AND recording_consent=TRUE", [req.params.ticketId]);
    if (!ticket) return res.status(403).json({ error: '녹취에 동의한 전화 상담만 등록할 수 있습니다.' });
    const mime = req.get('content-type').split(';')[0];
    const extension = { 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a' }[mime];
    if (!extension) return res.status(400).json({ error: '지원하지 않는 오디오 형식입니다.' });
    const fileName = `${crypto.randomUUID()}.${extension}`;
    await fs.mkdir(recordingDir, { recursive: true });
    await fs.writeFile(path.join(recordingDir, fileName), req.body, { flag: 'wx', mode: 0o600 });
    try {
      const [insert] = await pool.execute('INSERT INTO recordings (ticket_id,file_name,mime_type,retention_until) VALUES (?,?,?,DATE_ADD(NOW(),INTERVAL ? DAY))', [ticket.id, fileName, mime, retentionDays]);
      await pool.execute("INSERT INTO recording_events (recording_id,actor_user_id,action) VALUES (?,?,'registered')", [insert.insertId, req.user.id]);
      res.status(201).json({ id: insert.insertId });
    } catch (error) { await fs.unlink(path.join(recordingDir, fileName)).catch(() => {}); throw error; }
  }));
  app.get('/api/partner/recordings/:ticketId', requireUser, role('partner'), route(async (req, res) => {
    await purgeExpiredRecordings();
    const [recordings] = await pool.execute('SELECT id,retention_until,deleted_at,created_at FROM recordings WHERE ticket_id=? ORDER BY id DESC', [req.params.ticketId]);
    const ids = recordings.map(row => row.id);
    const events = ids.length ? (await pool.query(`SELECT recording_id,action,occurred_at FROM recording_events WHERE recording_id IN (${ids.map(() => '?').join(',')}) ORDER BY id DESC`, ids))[0] : [];
    await logAccess(req, 'view', 'recording_list', String(req.params.ticketId));
    res.json({ recordings, events });
  }));
  app.get('/api/partner/recordings/:id/audio', requireUser, role('partner'), route(async (req, res) => {
    await purgeExpiredRecordings();
    const [[recording]] = await pool.execute('SELECT id,file_name,mime_type FROM recordings WHERE id=? AND deleted_at IS NULL AND retention_until>NOW()', [req.params.id]);
    if (!recording) return res.status(404).json({ error: '재생 가능한 녹취가 없습니다.' });
    await pool.execute("INSERT INTO recording_events (recording_id,actor_user_id,action) VALUES (?,?,'played')", [recording.id, req.user.id]);
    await logAccess(req, 'play', 'recording', String(recording.id));
    res.type(recording.mime_type); res.sendFile(path.join(recordingDir, recording.file_name));
  }));
  setInterval(() => purgeExpiredRecordings().catch(error => console.error('recording retention:', error.message)), 60 * 60 * 1000).unref();
}
