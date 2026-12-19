/** Mailbox tạm: Cloudflare Email Worker (hquaml.de5.net), inboxkitten và mail.tm (fallback). */
import crypto from 'node:crypto';
import fs from 'node:fs';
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

/** Local-part kiểu BMH Cloud: bmh + 7 ký tự base36 ngẫu nhiên. */
export function cloudflareLocal() {
  return 'bmh' + crypto.randomBytes(6).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 7);
}

function decodeQuotedPrintable(input) {
  return String(input)
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** Text để bắt OTP: subject + body (bỏ headers, giải quoted-printable). */
function mailText(mail) {
  const raw = decodeQuotedPrintable(mail?.raw || '');
  const bodyAt = raw.search(/\r?\n\r?\n/);
  const body = bodyAt >= 0 ? raw.slice(bodyAt) : raw;
  return `${mail?.subject || ''}\n${body}`;
}

function mailKey(mail) {
  return crypto
    .createHash('sha1')
    .update(`${mail?.to || ''}|${mail?.received_at || ''}|${mail?.raw || ''}`)
    .digest('hex');
}

function readJsonl(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      out.push(JSON.parse(s));
    } catch {
      /* dòng hỏng thì bỏ qua */
    }
  }
  return out;
}

/**
 * Mailbox trên domain Cloudflare Email Worker của user (vd hquaml.de5.net).
 * Nhận mail qua WebSocket hub (wss://.../ws) và/hoặc đọc file jsonl logger ghi ra.
 */
export class CloudflareMailbox {
  constructor({ domain, local, wsUrl = '', mailFiles = [], otpPattern, log = () => {} } = {}) {
    if (!domain) throw new Error('CloudflareMailbox cần domain');
    this.domain = domain;
    this.local = local || cloudflareLocal();
    this.wsUrl = wsUrl;
    this.mailFiles = mailFiles.filter(Boolean);
    this.otpPattern = patternRegex(otpPattern);
    this.log = log;
    this.queue = [];
    this.ws = null;
    this.pingTimer = null;
    this.closed = false;
  }

  get provider() {
    return 'cloudflare';
  }

  get address() {
    return `${this.local}@${this.domain}`;
  }

  static async create(opts = {}) {
    const box = new CloudflareMailbox(opts);
    await box.connect();
    return box;
  }

  /** Mở WS hub trước khi gửi mã để không lỡ mail. Không có wsUrl thì chỉ đọc file. */
  async connect() {
    if (!this.wsUrl || this.ws) return this;
    try {
      this.ws = new WebSocket(this.wsUrl);
    } catch (e) {
      this.log(`cloudflare ws lỗi: ${e.message}`);
      this.ws = null;
      return this;
    }
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5000);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      this.ws.addEventListener('open', done, { once: true });
      this.ws.addEventListener('error', done, { once: true });
      this.ws.addEventListener('close', done, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      try {
        const m = JSON.parse(String(ev.data));
        if (m && (m.type === 'mail' || m.to)) this.queue.push(m);
      } catch {
        /* pong / text khác thì bỏ qua */
      }
    });
    this.ws.addEventListener('close', () => {
      this.ws = null;
      if (this.closed) return;
      const timer = setTimeout(() => this.connect().catch(() => {}), 5000);
      timer.unref?.();
    });
    this.pingTimer = setInterval(() => {
      if (this.ws?.readyState === 1) this.ws.send('ping');
    }, 25000);
    this.pingTimer.unref?.();
    return this;
  }

  close() {
    this.closed = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
  }

  /** Mail đến địa chỉ này (queue WS + các file jsonl). */
  allMails() {
    const fromFiles = this.mailFiles.flatMap(readJsonl);
    return [...fromFiles, ...this.queue];
  }

  matches(mail) {
    return String(mail?.to || '').toLowerCase().includes(this.address.toLowerCase());
  }

  /** Key các mail đã có trước khi gửi mã, để chỉ đọc mail mới. */
  async knownKeys() {
    const known = new Set();
    for (const m of this.allMails()) {
      if (this.matches(m)) known.add(mailKey(m));
    }
    return known;
  }

  async waitOtp(known = new Set(), timeoutMs = 120000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      for (const m of this.allMails()) {
        if (!this.matches(m)) continue;
        const key = mailKey(m);
        if (known.has(key)) continue;
        known.add(key);
        const otp = extractOtp(mailText(m), this.otpPattern);
        if (otp) return otp;
      }
      await sleep(3000);
    }
    return null;
  }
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
