// WhatsApp Cloud API (oficial da Meta)
import crypto from 'node:crypto';

const GRAPH = () => `https://graph.facebook.com/${process.env.GRAPH_VERSION || 'v23.0'}`;

export class CloudApiProvider {
  constructor(conn, hooks) {
    this.conn = conn;
    this.hooks = hooks; // { status(state, info), error(msg) }
  }

  get cfg() { return this.conn.cloud || {}; }

  async graph(path, { method = 'GET', body } = {}) {
    const res = await fetch(`${GRAPH()}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.cfg.accessToken}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || `Graph API HTTP ${res.status}`);
    return json;
  }

  async start() {
    if (!this.cfg.phoneNumberId || !this.cfg.accessToken) {
      this.hooks.status('error', { error: 'Informe Phone Number ID e Access Token' });
      return;
    }
    try {
      const info = await this.graph(`${this.cfg.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`);
      this.hooks.status('connected', {
        phone: info.display_phone_number,
        profileName: info.verified_name,
        quality: info.quality_rating,
      });
    } catch (e) {
      this.hooks.status('error', { error: e.message });
    }
  }

  async stop() { this.hooks.status('disconnected'); }
  async logout() { return this.stop(); }

  async sendText(contact, text) {
    const r = await this.graph(`${this.cfg.phoneNumberId}/messages`, {
      method: 'POST',
      body: { messaging_product: 'whatsapp', recipient_type: 'individual', to: contact.phone, type: 'text', text: { preview_url: true, body: text } },
    });
    return r.messages?.[0]?.id;
  }

  // Fora da janela de 24h a Meta só aceita templates aprovados
  async sendTemplate(contact, name, language = 'pt_BR', components = []) {
    const r = await this.graph(`${this.cfg.phoneNumberId}/messages`, {
      method: 'POST',
      body: { messaging_product: 'whatsapp', to: contact.phone, type: 'template', template: { name, language: { code: language }, components } },
    });
    return r.messages?.[0]?.id;
  }

  async markRead(externalId) {
    if (!externalId) return;
    await this.graph(`${this.cfg.phoneNumberId}/messages`, {
      method: 'POST',
      body: { messaging_product: 'whatsapp', status: 'read', message_id: externalId },
    }).catch(() => {});
  }
}

export function verifySignature(rawBody, header, appSecret) {
  if (!appSecret) return true; // sem App Secret configurado, não valida
  if (!header || !rawBody) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function extractText(m) {
  switch (m.type) {
    case 'text': return m.text?.body || '';
    case 'image': return m.image?.caption || '[imagem]';
    case 'video': return m.video?.caption || '[vídeo]';
    case 'document': return m.document?.caption || `[documento] ${m.document?.filename || ''}`.trim();
    case 'audio': return '[áudio]';
    case 'sticker': return '[figurinha]';
    case 'location': return `[localização] ${m.location?.latitude},${m.location?.longitude}`;
    case 'contacts': return '[contato]';
    case 'button': return m.button?.text || '[botão]';
    case 'interactive': return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '[interativo]';
    case 'reaction': return `[reação ${m.reaction?.emoji || ''}]`;
    default: return `[${m.type}]`;
  }
}

// Converte o payload do webhook em eventos simples
export function parseWebhook(body) {
  const events = [];
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      const phoneNumberId = v.metadata?.phone_number_id;
      const names = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of v.messages || []) {
        events.push({
          kind: 'message', phoneNumberId, externalId: m.id, from: m.from, name: names[m.from],
          type: m.type, text: extractText(m), timestamp: Number(m.timestamp) * 1000,
        });
      }
      for (const s of v.statuses || []) {
        events.push({ kind: 'status', phoneNumberId, externalId: s.id, status: s.status, error: s.errors?.[0]?.title });
      }
    }
  }
  return events;
}
