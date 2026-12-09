// WhatsApp via QR Code (WhatsApp Web, biblioteca Baileys — não oficial)
import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import { DATA_DIR } from '../db.js';

let B = null;
async function baileys() {
  if (!B) {
    const mod = await import('@whiskeysockets/baileys');
    B = {
      makeWASocket: mod.default?.default ?? mod.default ?? mod.makeWASocket,
      useMultiFileAuthState: mod.useMultiFileAuthState,
      DisconnectReason: mod.DisconnectReason,
      fetchLatestBaileysVersion: mod.fetchLatestBaileysVersion,
      Browsers: mod.Browsers,
    };
  }
  return B;
}

function extractText(msg) {
  const m = msg.message || {};
  const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m;
  return (
    inner.conversation ||
    inner.extendedTextMessage?.text ||
    inner.imageMessage?.caption || (inner.imageMessage && '[imagem]') ||
    inner.videoMessage?.caption || (inner.videoMessage && '[vídeo]') ||
    (inner.audioMessage && '[áudio]') ||
    (inner.documentMessage && `[documento] ${inner.documentMessage.fileName || ''}`.trim()) ||
    (inner.stickerMessage && '[figurinha]') ||
    (inner.locationMessage && '[localização]') ||
    inner.buttonsResponseMessage?.selectedDisplayText ||
    inner.listResponseMessage?.title ||
    (inner.reactionMessage && `[reação ${inner.reactionMessage.text || ''}]`) ||
    null
  );
}

const jidToPhone = (jid) => String(jid || '').split('@')[0].split(':')[0];

export class QrProvider {
  constructor(conn, hooks) {
    this.conn = conn;
    this.hooks = hooks; // { status, inbound, statusUpdate }
    this.sock = null;
    this.stopped = false;
    this.authDir = path.join(DATA_DIR, 'auth', conn.id);
  }

  async start() {
    this.stopped = false;
    const { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } = await baileys();
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
    let version;
    try { ({ version } = await fetchLatestBaileysVersion()); } catch {}

    this.hooks.status('connecting');
    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: Browsers?.ubuntu ? Browsers.ubuntu('Dream Messenger') : ['Dream Messenger', 'Chrome', '1.0'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    this.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        const dataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 300 });
        this.hooks.status('qr', { qr: dataUrl });
      }
      if (connection === 'open') {
        const me = sock.user || {};
        this.hooks.status('connected', { phone: jidToPhone(me.id), profileName: me.name || me.notify || '', qr: null });
      }
      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = code === DisconnectReason.loggedOut;
        if (loggedOut) {
          fs.rmSync(this.authDir, { recursive: true, force: true });
          this.hooks.status('disconnected', { qr: null, error: 'Sessão encerrada no celular. Gere um novo QR.' });
        } else if (!this.stopped) {
          this.hooks.status('connecting', { qr: null });
          setTimeout(() => !this.stopped && this.start().catch((e) => this.hooks.status('error', { error: e.message })), 3000);
        }
      }
    });

    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        const jid = msg.key.remoteJid;
        if (!jid || jid.endsWith('@g.us') || jid === 'status@broadcast' || jid.endsWith('@newsletter')) continue;
        const text = extractText(msg);
        if (text == null) continue;
        // Contas novas podem vir com @lid; o número real vem em remoteJidAlt/senderPn quando existe
        const altJid = msg.key.remoteJidAlt || msg.key.senderPn;
        const phoneJid = jid.endsWith('@lid') && altJid ? altJid : jid;
        this.hooks.inbound({
          externalId: msg.key.id,
          direction: msg.key.fromMe ? 'out' : 'in',
          phone: jidToPhone(phoneJid),
          jid,
          name: msg.key.fromMe ? undefined : msg.pushName,
          text,
          type: 'text',
          timestamp: Number(msg.messageTimestamp) * 1000 || Date.now(),
        });
      }
    });

    sock.ev.on('messages.update', (updates) => {
      const map = { 2: 'sent', 3: 'delivered', 4: 'read', 5: 'read' };
      for (const u of updates) {
        const st = map[u.update?.status];
        if (st && u.key?.fromMe) this.hooks.statusUpdate(u.key.id, st);
      }
    });
  }

  async stop() {
    this.stopped = true;
    try { this.sock?.end?.(undefined); } catch {}
    this.sock = null;
    this.hooks.status('disconnected', { qr: null });
  }

  async logout() {
    this.stopped = true;
    try { await this.sock?.logout(); } catch {}
    this.sock = null;
    fs.rmSync(this.authDir, { recursive: true, force: true });
    this.hooks.status('disconnected', { qr: null, phone: null, profileName: null });
  }

  async sendText(contact, text) {
    if (!this.sock) throw new Error('Conexão QR não está ativa');
    const jid = contact.jid || `${contact.phone}@s.whatsapp.net`;
    const r = await this.sock.sendMessage(jid, { text });
    return r?.key?.id;
  }

  async sendTemplate() { throw new Error('Templates só existem na API oficial'); }

  async markRead(externalId, contact) {
    if (!this.sock || !externalId) return;
    const jid = contact?.jid || `${contact?.phone}@s.whatsapp.net`;
    await this.sock.readMessages([{ remoteJid: jid, id: externalId, fromMe: false }]).catch(() => {});
  }
}
