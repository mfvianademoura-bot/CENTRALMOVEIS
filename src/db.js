// Banco simples em arquivo JSON (sem dependências nativas).
// Para produção com muito volume, troque por Postgres/SQLite mantendo as mesmas funções.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'db.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

const defaults = () => ({
  connections: [],
  contacts: [],
  messages: [],
  stages: [
    { id: 'novo', name: 'Novo lead', color: '#3b82f6', order: 0 },
    { id: 'atendimento', name: 'Em atendimento', color: '#f59e0b', order: 1 },
    { id: 'proposta', name: 'Proposta enviada', color: '#8b5cf6', order: 2 },
    { id: 'ganho', name: 'Fechado / ganho', color: '#10b981', order: 3 },
    { id: 'perdido', name: 'Perdido', color: '#ef4444', order: 4 },
  ],
});

let data = defaults();
if (fs.existsSync(FILE)) {
  try { data = { ...defaults(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; }
  catch (e) { console.error('db.json corrompido, iniciando vazio:', e.message); }
}

let timer = null;
function flush() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, FILE);
}
export function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 250);
}
process.on('exit', () => { clearTimeout(timer); try { flush(); } catch {} });

export const newId = () => crypto.randomUUID();
export const now = () => new Date().toISOString();
export const db = () => data;

// ---------- Conexões ----------
export function publicConnection(c) {
  const { cloud, ...rest } = c;
  return {
    ...rest,
    cloud: cloud ? { phoneNumberId: cloud.phoneNumberId, wabaId: cloud.wabaId, hasToken: !!cloud.accessToken } : undefined,
  };
}
export const getConnection = (id) => data.connections.find((c) => c.id === id);

// ---------- Contatos ----------
export const onlyDigits = (s) => String(s || '').replace(/\D/g, '');

export function findContactByPhone(phone) {
  const p = onlyDigits(phone);
  return data.contacts.find((c) => c.phone === p);
}

export function upsertContact({ phone, name, jid, connectionId }) {
  const p = onlyDigits(phone);
  let c = findContactByPhone(p);
  if (!c) {
    c = {
      id: newId(), phone: p, name: name || '+' + p, jid: jid || null,
      connectionId: connectionId || null, stageId: data.stages[0]?.id || null,
      tags: [], notes: '', value: 0, unread: 0,
      lastMessage: '', lastMessageAt: null, createdAt: now(),
    };
    data.contacts.push(c);
  } else {
    if (name && (!c.name || c.name === '+' + c.phone)) c.name = name;
    if (jid) c.jid = jid;
    if (connectionId) c.connectionId = connectionId;
  }
  save();
  return c;
}

// ---------- Mensagens ----------
export function addMessage(msg) {
  if (msg.externalId && data.messages.some((m) => m.externalId === msg.externalId)) return null;
  const m = { id: newId(), status: msg.direction === 'out' ? 'sent' : 'received', createdAt: now(), ...msg };
  data.messages.push(m);
  const c = data.contacts.find((x) => x.id === m.contactId);
  if (c) {
    c.lastMessage = m.text?.slice(0, 120) || `[${m.type}]`;
    c.lastMessageAt = m.createdAt;
    if (m.direction === 'in') c.unread = (c.unread || 0) + 1;
  }
  save();
  return m;
}

export function updateMessageStatus(externalId, status) {
  const m = data.messages.find((x) => x.externalId === externalId);
  if (!m) return null;
  const rank = { failed: 99, sent: 1, delivered: 2, read: 3 };
  if (status === 'failed' || (rank[status] || 0) > (rank[m.status] || 0)) { m.status = status; save(); }
  return m;
}
