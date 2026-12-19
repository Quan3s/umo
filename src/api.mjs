/** UMOCloud API client (h5app v2): sign, call, captcha OCR, send-code, login, receive-instance. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { jenc } from './util.mjs';

const execFileAsync = promisify(execFile);
let captchaSeq = 0;

export class UmoApi {
  constructor({ baseUrl, salt, client = {}, captcha = {}, proxy = '', log = console.log } = {}) {
    this.baseUrl = baseUrl;
    this.salt = salt;
    this.client = client;
    this.captchaCfg = captcha;
    this.proxy = String(proxy || '').trim();
    this.log = log;
  }

  setProxy(proxy) {
    this.proxy = String(proxy || '').trim();
    return this.proxy;
  }

  /** Tham số chung mà app gửi kèm mọi request. `cuid` giữ nguyên session captcha khi truyền vào. */
  commonParams(userId = '', cuid = '') {
    const ts = String(Date.now());
    const id = cuid || ts + String(Math.floor(1000000 + Math.random() * 9000000)) + (this.client.clientCode || 'ae02b');
    return {
      cuid: id,
      ts,
      userId: String(userId || ''),
      cid: String(this.client.cid || ''),
      chnl: String(this.client.chnl || ''),
      cver: String(this.client.cver || ''),
      locale: String(this.client.locale || ''),
      clientType: String(this.client.clientType || ''),
    };
  }

  /** md5(query đã sort + salt).slice(4, 20) - giống app UMO. */
  sign(params) {
    const q = Object.keys(params)
      .sort((a, b) => a.localeCompare(b))
      .map((k) => `${jenc(k)}=${jenc(params[k])}`)
      .join('&');
    return crypto.createHash('md5').update(q + this.salt, 'utf8').digest('hex').slice(4, 20);
  }

  headers(params, token = null) {
    const h = {
      'x-signature': this.sign(params),
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': this.client.userAgent || 'Mozilla/5.0',
      clientType: String(this.client.clientType || 'h5'),
      'tenant-id': String(this.client.tenantId || ''),
      'client-brand-id': String(this.client.clientBrandId || ''),
      origin: this.baseUrl,
      referer: this.baseUrl + '/',
    };
    if (token) h.authorization = `Bearer ${token}`;
    return h;
  }

  /** Gọi API. Trả { json?, raw, image?, cuid }. */
  async call(pathname, data = {}, { token = null, userId = '', cuid = '' } = {}) {
    const params = { ...this.commonParams(userId, cuid), ...data };
    const headers = this.headers(params, token);
    const body = new URLSearchParams(params).toString();
    const url = this.baseUrl + pathname;

    let buf;
    if (this.proxy) {
      buf = await this.curlFetch(url, { headers, body });
    } else {
      const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(30000) });
      buf = Buffer.from(await res.arrayBuffer());
    }

    const base = { cuid: params.cuid, raw: buf.toString('utf8') };
    if (buf[0] === 0xff && buf[1] === 0xd8) return { ...base, image: buf };
    try {
      return { ...base, json: JSON.parse(base.raw) };
    } catch {
      return base;
    }
  }

  /** Gọi qua curl khi cần proxy (fetch không hỗ trợ socks). */
  curlFetch(url, { headers, body }) {
    return new Promise((resolve, reject) => {
      // curl -x không nhận user:pass@host ổn định -> tách sang -U.
      const m = String(this.proxy).match(/^(\w+):\/\/(?:([^:@/]+):([^@/]+)@)?(.+)$/);
      if (!m) return reject(new Error(`proxy không hợp lệ: ${this.proxy}`));
      const [, scheme, user, pass, hostport] = m;
      const args = ['-sS', '-m', '30', '-x', `${scheme}://${hostport}`];
      if (user) args.push('-U', `${user}:${pass || ''}`);
      args.push('-X', 'POST', url);
      for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
      args.push('--data', body);
      execFile('curl', args, { encoding: 'buffer', maxBuffer: 20 * 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(new Error(`curl proxy lỗi: ${err.message}`));
        resolve(stdout);
      });
    });
  }

  /** OCR captcha: thử nhiều biến thể ảnh + psm + whitelist, trả danh sách đáp án. */
  async ocrCandidates(buf) {
    const cfg = this.captchaCfg || {};
    if (cfg.ocr === false) return [];

    const variants = [buf];
    try {
      const { default: sharp } = await import('sharp');
      const base = sharp(buf).grayscale().resize({ width: 400 });
      variants.push(await base.clone().toBuffer());
      variants.push(await base.clone().normalize().threshold(140).toBuffer());
      variants.push(await base.clone().normalize().threshold(175).toBuffer());
      variants.push(await base.clone().normalize().threshold(110).toBuffer());
    } catch {
      /* không có sharp thì dùng ảnh gốc */
    }

    const out = new Set();
    const file = path.join(os.tmpdir(), `umo-captcha-${process.pid}-${++captchaSeq}.jpg`);
    const minLength = Number(cfg.minLength || 4);
    const whitelists = ['0123456789', 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'];
    try {
      for (const img of variants) {
        fs.writeFileSync(file, img);
        for (const psm of cfg.psm || ['8', '7', '13']) {
          for (const wl of whitelists) {
            try {
              const { stdout } = await execFileAsync(cfg.tesseract || 'tesseract', [
                file, 'stdout', '--psm', String(psm), '-c', `tessedit_char_whitelist=${wl}`,
              ]);
              const clean = stdout.replace(wl === whitelists[0] ? /[^0-9]/g : /[^A-Za-z0-9]/g, '');
              if (clean.length >= minLength) out.add(clean.slice(0, 8));
            } catch {
              /* tesseract lỗi thì bỏ qua biến thể */
            }
          }
        }
      }
    } finally {
      try { fs.unlinkSync(file); } catch { /* ignore */ }
    }
    return [...out];
  }

  async captcha() {
    const r = await this.call('/saas-api/cloud-client/auth/get-captcha', { type: 'mail' });
    if (!r.image) {
      throw new Error(`get-captcha${this.proxy ? ` (proxy ${this.proxy})` : ''}: ${String(r.raw || 'empty response').slice(0, 120)}`);
    }
    return { cuid: r.cuid, candidates: await this.ocrCandidates(r.image) };
  }

  /**
   * Lấy captcha rồi thử lần lượt các đáp án OCR trên cùng session (cùng cuid).
   * Trả response đầu tiên không phải "captcha sai", hoặc null nếu hết lượt.
   */
  async tryCaptcha(pathname, buildData, { token = null, userId = '', label = 'call' } = {}) {
    const maxRounds = Number(this.captchaCfg?.maxRounds || 4);
    for (let round = 0; round < maxRounds; round++) {
      const { cuid, candidates } = await this.captcha();
      if (!candidates.length) continue;
      for (const code of candidates) {
        const r = await this.call(pathname, buildData(code), { token, userId, cuid });
        if (r.json?.code === 1009000003) continue; // captcha sai -> thử đáp án khác
        this.log(`${label} (captcha ${code}):`, String(r.raw || '').slice(0, 140));
        return r;
      }
    }
    return null;
  }

  /** Gửi mã xác thực. Trả 'ok' | 'mail' (captcha đúng nhưng mail lỗi) | 'fail'. */
  async sendCode(email) {
    const r = await this.tryCaptcha(
      '/saas-api/cloud-client/auth/send-verification-code',
      (code) => ({ account: email, accountType: 'mail', scene: '1', captcha: code }),
      { label: 'send-code' },
    );
    if (!r) return 'fail';
    if (r.json?.code === 0) return 'ok';
    if (r.json?.code === 1009000020 || /status":500|Internal Server Error/.test(String(r.raw || ''))) return 'mail';
    return 'fail';
  }

  async login(email, otp) {
    const r = await this.tryCaptcha(
      '/saas-api/cloud-client/auth/login',
      (code) => ({ loginType: 'MAIL_CODE', account: email, captcha: code, authContent: otp }),
      { label: 'login' },
    );
    return r?.json?.code === 0 ? r.json.data || {} : null;
  }

  receiveInstance(token, userId) {
    return this.call('/saas-api/cloud-client/user/receive-instance', {}, { token, userId });
  }

  subscribePage(token, userId, { pageNum = 1, pageSize = 10 } = {}) {
    return this.call('/saas-api/cloud-client/instance/subscribe-page', { pageNum, pageSize }, { token, userId });
  }

  // ---- share instance ----
  createShareCode(token, userId, data) {
    return this.call('/saas-api/cloud-client/instance/create-share-code', data, { token, userId });
  }

  codeShare(token, userId, data) {
    return this.call('/saas-api/cloud-client/instance/code-share', data, { token, userId });
  }

  accountShare(token, userId, data) {
    return this.call('/saas-api/cloud-client/instance/account-share', data, { token, userId });
  }

  shareCodePage(token, userId, data = {}) {
    return this.call('/saas-api/cloud-client/instance/share-code-page', data, { token, userId });
  }

  shareRecordPage(token, userId, data = {}) {
    return this.call('/saas-api/cloud-client/instance/share-record-page', data, { token, userId });
  }

  shareCodeDetails(token, userId, data) {
    return this.call('/saas-api/cloud-client/instance/share-code-details', data, { token, userId });
  }

  shareCodeRenewal(token, userId, data) {
    return this.call('/saas-api/cloud-client/instance/share-code-renewal', data, { token, userId });
  }

  shareCodeCancel(token, userId, data) {
    return this.call('/saas-api/cloud-client/instance/share-code-cancel', data, { token, userId });
  }

  shareCancel(token, userId, data) {
    return this.call('/saas-api/cloud-client/instance/share-cancel', data, { token, userId });
  }
}
