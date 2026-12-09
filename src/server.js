import express from 'express';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { db, save, newId, now, publicConnection, getConnection, upsertContact, addMessage, onlyDigits } from './db.js';
import { parseWebhook, verifySignature } from './channels/cloudApi.js';
import {
  setIO, startConnection, stopConnection, logoutConnection, providerFor,
  findCloudConnectionByPhoneNumberId, handleInbound, bootConnections,
} from './channels/manager.js';
import { updateMessageStatus } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const USER = process.env.PANEL_USER || 'admin';
const PASS = process.env.PANEL_PASS || 'admin';
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || 'dream-verify-123';
const APP_SECRET = process.env.WHATSAPP_APP_SECRET || '';

if (!process.env.PANEL_PASS) console.warn('⚠️  PANEL_PASS não definido — usando senha padrão "admin". Defina no .env!');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
setIO(io);

app.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));

// ---------------- Autenticação simples por cookie ----------------
const sessions = new Set();
const parseCookies = (h = '') => Object.fromEntries(h.split(';').map((p) => p.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const isAuthed = (cookieHeader) => sessions.has(parseCookies(cookieHeader).dm_session);

app.post('/api/login', (req, res) => {
  const { user, pass } = req.body || {};
  if (user !== USER || pass !== PASS) return res.status(401).json({ error: 'Usuário ou senha inválidos' });
  const token = crypto.randomBytes(24).toString('hex');
  sessions.add(token);
  res.setHeader('Set-Cookie', `dm_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 7}`);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => {
  sessions.delete(parseCookies(req.headers.cookie).dm_session);
  res.setHeader('Set-Cookie', 'dm_session=; Path=/; Max-Age=0');
  res.json({ ok: true });
});
app.use('/api', (req, res, next) => (isAuthed(req.headers.cookie) ? next() : res.status(401).json({ error: 'Não autenticado' })));
io.use((socket, next) => (isAuthed(socket.handshake.headers.cookie) ? next() : next(new Error('unauthorized'))));

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(400).json({ error: e.message }));

// ---------------- Estado geral ----------------
app.get('/api/state', (req, res) => {
  const d = db();
  res.json({
    stages: [...d.stages].sort((a, b) => a.order - b.order),
    connections: d.connections.map(publicConnection),
    contacts: d.contacts,
    config: { webhookPath: '/webhook/whatsapp', verifyToken: VERIFY_TOKEN, signatureCheck: !!APP_SECRET },
  });
});

// ---------------- Contatos ----------------
app.post('/api/contacts', wrap((req, res) => {
  const { phone, name } = req.body || {};
  if (onlyDigits(phone).length < 10) throw new Error('Telefone inválido (use DDI + DDD + número, ex: 5511999998888)');
  const c = upsertContact({ phone, name });
  io.emit('contact', c);
  res.json(c);
}));

app.patch('/api/contacts/:id', wrap((req, res) => {
  const c = db().contacts.find((x) => x.id === req.params.id);
  if (!c) throw new Error('Contato não encontrado');
  for (const k of ['name', 'stageId', 'tags', 'notes', 'value', 'email', 'connectionId']) if (k in req.body) c[k] = req.body[k];
  if (typeof c.value !== 'number') c.value = Number(c.value) || 0;
  save();
  io.emit('contact', c);
  res.json(c);
}));

app.delete('/api/contacts/:id', wrap((req, res) => {
  const d = db();
  d.contacts = d.contacts.filter((c) => c.id !== req.params.id);
  d.messages = d.messages.filter((m) => m.contactId !== req.params.id);
  save();
  io.emit('contact:deleted', { id: req.params.id });
  res.json({ ok: true });
}));

app.get('/api/contacts/:id/messages', (req, res) => {
  res.json(db().messages.filter((m) => m.contactId === req.params.id).slice(-500));
});

app.post('/api/contacts/:id/read', wrap(async (req, res) => {
  const c = db().contacts.find((x) => x.id === req.params.id);
  if (!c) throw new Error('Contato não encontrado');
  c.unread = 0; save();
  io.emit('contact', c);
  const lastIn = [...db().messages].reverse().find((m) => m.contactId === c.id && m.direction === 'in');
  try { if (lastIn) await providerFor(c, lastIn.connectionId).provider.markRead(lastIn.externalId, c); } catch {}
  res.json({ ok: true });
}));

app.post('/api/contacts/:id/send', wrap(async (req, res) => {
  const c = db().contacts.find((x) => x.id === req.params.id);
  if (!c) throw new Error('Contato não encontrado');
  const text = String(req.body?.text || '').trim();
  if (!text) throw new Error('Mensagem vazia');
  const { provider, connectionId, conn } = providerFor(c, req.body?.connectionId);
  if (conn.type === 'cloud') {
    const last = c.lastInboundAt ? Date.parse(c.lastInboundAt) : 0;
    if (Date.now() - last > 24 * 3600 * 1000) {
      throw new Error('Fora da janela de 24h da API oficial: envie um template aprovado.');
    }
  }
  const externalId = await provider.sendText(c, text);
  c.connectionId = connectionId;
  const msg = addMessage({ contactId: c.id, connectionId, direction: 'out', type: 'text', text, externalId, author: USER });
  if (msg) io.emit('message', { message: msg, contact: c });
  res.json(msg);
}));

app.post('/api/contacts/:id/template', wrap(async (req, res) => {
  const c = db().contacts.find((x) => x.id === req.params.id);
  if (!c) throw new Error('Contato não encontrado');
  const { name, language = 'pt_BR', connectionId: cid } = req.body || {};
  if (!name) throw new Error('Informe o nome do template');
  const { provider, connectionId } = providerFor(c, cid);
  const externalId = await provider.sendTemplate(c, name, language);
  const msg = addMessage({ contactId: c.id, connectionId, direction: 'out', type: 'template', text: `[template: ${name}]`, externalId, author: USER });
  if (msg) io.emit('message', { message: msg, contact: c });
  res.json(msg);
}));

// ---------------- Etapas do funil ----------------
app.post('/api/stages', wrap((req, res) => {
  const { name, color = '#64748b' } = req.body || {};
  if (!name) throw new Error('Nome obrigatório');
  const s = { id: newId(), name, color, order: db().stages.length };
  db().stages.push(s); save();
  io.emit('stages', db().stages);
  res.json(s);
}));
app.delete('/api/stages/:id', wrap((req, res) => {
  const d = db();
  if (d.stages.length <= 1) throw new Error('Mantenha pelo menos uma etapa');
  d.stages = d.stages.filter((s) => s.id !== req.params.id);
  for (const c of d.contacts) if (c.stageId === req.params.id) c.stageId = d.stages[0].id;
  save();
  io.emit('stages', d.stages);
  res.json({ ok: true });
}));

// ---------------- Conexões ----------------
app.post('/api/connections', wrap(async (req, res) => {
  const { name, type, phoneNumberId, accessToken, wabaId } = req.body || {};
  if (!['cloud', 'qr'].includes(type)) throw new Error('Tipo deve ser "cloud" ou "qr"');
  if (type === 'cloud' && (!phoneNumberId || !accessToken)) throw new Error('Phone Number ID e Access Token são obrigatórios');
  if (type === 'cloud' && findCloudConnectionByPhoneNumberId(phoneNumberId)) throw new Error('Esse Phone Number ID já está cadastrado');
  const c = {
    id: newId(), name: name || (type === 'cloud' ? 'API oficial' : 'WhatsApp QR'), type,
    status: 'disconnected', enabled: false, createdAt: now(),
    cloud: type === 'cloud' ? { phoneNumberId: String(phoneNumberId).trim(), accessToken: String(accessToken).trim(), wabaId } : undefined,
  };
  db().connections.push(c); save();
  io.emit('connection', publicConnection(c));
  await startConnection(c.id);
  res.json(publicConnection(c));
}));

app.patch('/api/connections/:id', wrap(async (req, res) => {
  const c = getConnection(req.params.id);
  if (!c) throw new Error('Conexão não encontrada');
  if (req.body.name) c.name = req.body.name;
  if (c.type === 'cloud' && req.body.accessToken) c.cloud.accessToken = String(req.body.accessToken).trim();
  save();
  io.emit('connection', publicConnection(c));
  res.json(publicConnection(c));
}));

app.post('/api/connections/:id/start', wrap(async (req, res) => { await startConnection(req.params.id); res.json({ ok: true }); }));
app.post('/api/connections/:id/stop', wrap(async (req, res) => { await stopConnection(req.params.id); res.json({ ok: true }); }));
app.post('/api/connections/:id/logout', wrap(async (req, res) => { await logoutConnection(req.params.id); res.json({ ok: true }); }));
app.delete('/api/connections/:id', wrap(async (req, res) => {
  await logoutConnection(req.params.id);
  db().connections = db().connections.filter((c) => c.id !== req.params.id);
  save();
  io.emit('connection:deleted', { id: req.params.id });
  res.json({ ok: true });
}));

// ---------------- Webhook da API oficial (público) ----------------
app.get('/webhook/whatsapp', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === VERIFY_TOKEN) {
    return res.status(200).send(req.query['hub.challenge']);
  }
  res.sendStatus(403);
});

app.post('/webhook/whatsapp', (req, res) => {
  if (!verifySignature(req.rawBody, req.headers['x-hub-signature-256'], APP_SECRET)) return res.sendStatus(401);
  res.sendStatus(200); // responde rápido para a Meta não reenviar
  for (const ev of parseWebhook(req.body)) {
    const conn = findCloudConnectionByPhoneNumberId(ev.phoneNumberId);
    if (!conn) { console.warn('Webhook para phone_number_id desconhecido:', ev.phoneNumberId); continue; }
    if (ev.kind === 'message') {
      handleInbound(conn.id, { externalId: ev.externalId, direction: 'in', phone: ev.from, name: ev.name, text: ev.text, type: ev.type, timestamp: ev.timestamp });
    } else if (ev.kind === 'status') {
      const m = updateMessageStatus(ev.externalId, ev.status);
      if (m) io.emit('message:status', { id: m.id, contactId: m.contactId, status: m.status, error: ev.error });
    }
  }
});

// ---------------- Front-end ----------------
app.use(express.static(path.join(__dirname, '..', 'public')));

server.listen(PORT, async () => {
  console.log(`✅ Dream Messenger CRM rodando em http://localhost:${PORT}`);
  console.log(`   Webhook da API oficial: <sua-url-publica>/webhook/whatsapp  (verify token: ${VERIFY_TOKEN})`);
  await bootConnections();
});
