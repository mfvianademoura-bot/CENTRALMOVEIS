// Orquestra as conexões: cada conexão usa o provedor do seu tipo (cloud | qr)
import { CloudApiProvider } from './cloudApi.js';
import { QrProvider } from './qrBaileys.js';
import { db, save, getConnection, publicConnection, upsertContact, addMessage, updateMessageStatus } from '../db.js';

const providers = new Map();
let io = null;
export const setIO = (s) => { io = s; };
const emit = (ev, payload) => io?.emit(ev, payload);

function hooksFor(conn) {
  return {
    status(state, info = {}) {
      const c = getConnection(conn.id);
      if (!c) return;
      Object.assign(c, info, { status: state, updatedAt: new Date().toISOString() });
      if (state !== 'error' && !('error' in info)) c.error = null;
      save();
      emit('connection', publicConnection(c));
    },
    inbound(evt) { handleInbound(conn.id, evt); },
    statusUpdate(externalId, status) {
      const m = updateMessageStatus(externalId, status);
      if (m) emit('message:status', { id: m.id, contactId: m.contactId, status: m.status });
    },
  };
}

export function handleInbound(connectionId, evt) {
  const contact = upsertContact({ phone: evt.phone, name: evt.name, jid: evt.jid, connectionId });
  const msg = addMessage({
    contactId: contact.id, connectionId, direction: evt.direction || 'in',
    type: evt.type || 'text', text: evt.text, externalId: evt.externalId,
    ...(evt.timestamp ? { createdAt: new Date(evt.timestamp).toISOString() } : {}),
  });
  if (!msg) return;
  if (msg.direction === 'in') {
    const c = db().contacts.find((x) => x.id === contact.id);
    if (c) c.lastInboundAt = msg.createdAt; // controle da janela de 24h da API oficial
  }
  emit('message', { message: msg, contact });
}

export async function startConnection(id) {
  const conn = getConnection(id);
  if (!conn) throw new Error('Conexão não encontrada');
  await stopConnection(id, { silent: true });
  const P = conn.type === 'cloud' ? CloudApiProvider : QrProvider;
  const p = new P(conn, hooksFor(conn));
  providers.set(id, p);
  conn.enabled = true; save();
  p.start().catch((e) => hooksFor(conn).status('error', { error: e.message }));
}

export async function stopConnection(id, { silent = false } = {}) {
  const p = providers.get(id);
  providers.delete(id);
  if (p) await p.stop();
  const conn = getConnection(id);
  if (conn && !silent) { conn.enabled = false; save(); }
}

export async function logoutConnection(id) {
  const p = providers.get(id);
  providers.delete(id);
  if (p) await p.logout();
  const conn = getConnection(id);
  if (conn) { conn.enabled = false; save(); }
}

export function providerFor(contact, connectionId) {
  const id = connectionId || contact.connectionId || db().connections.find((c) => c.status === 'connected')?.id;
  const p = id && providers.get(id);
  if (!p) throw new Error('Nenhuma conexão ativa para enviar. Conecte um número em "Conexões".');
  return { provider: p, connectionId: id, conn: getConnection(id) };
}

export function findCloudConnectionByPhoneNumberId(pnid) {
  return db().connections.find((c) => c.type === 'cloud' && c.cloud?.phoneNumberId === pnid);
}

export async function bootConnections() {
  for (const c of db().connections) {
    c.qr = null;
    if (c.enabled) startConnection(c.id).catch((e) => console.error(`[${c.name}]`, e.message));
    else c.status = 'disconnected';
  }
  save();
}
