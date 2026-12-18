/** Mailbox tạm: inboxkitten (mặc định) và mail.tm (fallback). */
import crypto from 'node:crypto';
import { sleep, extractOtp } from './util.mjs';

function patternRegex(pattern) {
  if (pattern instanceof RegExp) return pattern;
  try {
    return new RegExp(pattern || '\\b(\\d{6})\\b');
  } catch {
    return /\b(\d{6})\b/;
  }
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000), ...opts });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

export class InboxKittenBox {
  constructor({ apiBase, domain, local, otpPattern } = {}) {
    this.apiBase = apiBase;
    this.domain = domain;
    this.local = local;
    this.otpPattern = patternRegex(otpPattern);
  }

  get provider() {
    return 'inboxkitten';
  }

  get address() {
    return `${this.local}@${this.domain}`;
  }

  async list() {
    try {
      const rows = await fetchJson(`${this.apiBase}/list?recipient=${encodeURIComponent(this.local)}`);
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  }

  async getHtml(storage) {
    const url = `${this.apiBase}/getHtml?region=${encodeURIComponent(storage.region)}&key=${encodeURIComponent(storage.key)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    return res.ok ? res.text() : '';
  }

  /** Tập key mail có sẵn trước khi gửi mã, để chỉ đọc mail mới. */
  async knownKeys() {
    return new Set((await this.list()).map((m) => m?.storage?.key).filter(Boolean));
  }

  async waitOtp(known, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      for (const m of await this.list()) {
        const st = m?.storage || {};
        if (!st.key || known.has(st.key)) continue;
        known.add(st.key);
        try {
          const otp = extractOtp(await this.getHtml(st), this.otpPattern);
          if (otp) return otp;
        } catch {
          /* mail lỗi thì bỏ qua */
        }
      }
      await sleep(4000);
    }
    return null;
  }
}

export class MailTmBox {
  constructor({ apiBase, address, token, password, otpPattern } = {}) {
    this.apiBase = apiBase;
    this.address = address;
    this.token = token;
    this.password = password;
    this.otpPattern = patternRegex(otpPattern);
  }

  get provider() {
    return 'mailtm';
  }

  static async create({ apiBase, prefix = 'umo', otpPattern } = {}) {
    const doms = await fetchJson(`${apiBase}/domains`);
    const items = Array.isArray(doms) ? doms : doms?.['hydra:member'] || [];
    const domain = items[0]?.domain;
    if (!domain) throw new Error('mail.tm không có domain');

    const address = `${prefix}${crypto.randomBytes(5).toString('hex')}@${domain}`;
    const password = 'Tm@' + crypto.randomBytes(6).toString('hex');
    await mailTmJson(apiBase, '/accounts', { method: 'POST', body: { address, password } });
    const tok = await mailTmJson(apiBase, '/token', { method: 'POST', body: { address, password } });
    return new MailTmBox({ apiBase, address, token: tok.token, password, otpPattern });
  }

  async waitOtp(timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      try {
        const r = await mailTmJson(this.apiBase, '/messages', { token: this.token });
        const arr = Array.isArray(r) ? r : r?.['hydra:member'] || [];
        for (const m of arr) {
          const d = await mailTmJson(this.apiBase, '/messages/' + m.id, { token: this.token });
          const otp = extractOtp(`${d.subject || ''}\n${d.text || ''}\n${d.html || ''}`, this.otpPattern);
          if (otp) return otp;
        }
      } catch {
        /* rate limit / mạng lỗi thì thử lại */
      }
      await sleep(4000);
    }
    return null;
  }
}

async function mailTmJson(apiBase, pathname, { method = 'GET', body, token } = {}) {
  const headers = { accept: 'application/json', 'user-agent': 'Mozilla/5.0' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(apiBase + pathname, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`mail.tm ${pathname} ${res.status}: ${text.slice(0, 120)}`);
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
