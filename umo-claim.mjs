#!/usr/bin/env node
/**
 * UMOCloud claim tool (app.umocloud.com h5app v2).
 *
 * Flow: captcha ảnh (OCR tesseract) -> gửi mã -> đọc OTP inboxkitten
 *       -> captcha -> login -> receive-instance (trial).
 *
 * Dùng:
 *   node umo-claim.mjs --count 1 --out accounts.txt
 */
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';

const execFileAsync = promisify(execFile);

const BASE = 'https://app.umocloud.com';
const SALT = 'yrE=2EK=6GGqmTzeRpVE00AAdBiExPFedOTQO991fE5VWGIR';
const INBOX_API = 'https://inboxkitten.com/api/v1/mail';
const MAILTM_API = 'https://api.mail.tm';

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const COUNT = Math.max(1, Number(arg('count', 1)));
const OUT = arg('out', 'accounts.txt');
const OTP_TIMEOUT_MS = Number(arg('otp-timeout', 180000));
const POOL = args.includes('--pool') || process.env.UMO_POOL === '1';
const DB_URL = arg('database-url', process.env.DATABASE_URL || '');
const DB_TABLE = arg('table', process.env.UMO_DB_TABLE || 'umo_pool');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);

/** Java-style URL encode như objectToQueryString của app. */
function jenc(v) {
  return encodeURIComponent(String(v))
    .replace(/%20/g, '+')
    .replace(/[!'()~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function commonParams(userId = '') {
  const ts = String(Date.now());
  const cuid = ts + String(Math.floor(1000000 + Math.random() * 9000000)) + 'ae02b';
  return { cuid, ts, userId: String(userId || ''), cid: '50000', chnl: 'h5_cphone', cver: '1000000', locale: 'en-US', clientType: 'h5' };
}

function sign(params) {
  const q = Object.keys(params).sort((a, b) => a.localeCompare(b)).map((k) => `${jenc(k)}=${jenc(params[k])}`).join('&');
  return crypto.createHash('md5').update(q + SALT, 'utf8').digest('hex').slice(4, 20);
}

async function call(path, data = {}, { token = null, userId = '' } = {}) {
  const params = { ...commonParams(userId), ...data };
  const headers = {
    'x-signature': sign(params),
    'content-type': 'application/x-www-form-urlencoded',
    'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36',
    clientType: 'h5',
    'tenant-id': '242',
    'client-brand-id': '108',
    origin: BASE,
    referer: BASE + '/',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers,
    body: new URLSearchParams(params).toString(),
  });
  const ct = res.headers.get('content-type') || '';
  if (/image\//.test(ct)) return { image: Buffer.from(await res.arrayBuffer()) };
  const text = await res.text();
  try {
    return { json: JSON.parse(text), raw: text };
  } catch {
    return { raw: text };
  }
}

async function ocr(buf) {
  const file = '/tmp/umo-captcha.jpg';
  fs.writeFileSync(file, buf);
  try {
    const { stdout } = await execFileAsync('tesseract', [
      file, 'stdout', '--psm', '7',
      '-c', 'tessedit_char_whitelist=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    ]);
    return stdout.replace(/[^A-Za-z0-9]/g, '');
  } catch {
    return '';
  }
}

async function captcha() {
  const r = await call('/saas-api/cloud-client/auth/get-captcha', { type: 'mail' });
  if (!r.image) throw new Error('get-captcha: ' + String(r.raw || '').slice(0, 150));
  return ocr(r.image);
}

async function sendCode(email) {
  for (let i = 0; i < 6; i++) {
    const code = await captcha();
    const r = await call('/saas-api/cloud-client/auth/send-verification-code', {
      account: email, accountType: 'mail', scene: '1', captcha: code,
    });
    log(`send-code (captcha ${code}):`, String(r.raw || '').slice(0, 150));
    if (r.json?.code === 0) return true;
  }
  return false;
}

async function inboxList(local) {
  try {
    const res = await fetch(`${INBOX_API}/list?recipient=${encodeURIComponent(local)}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    });
    return res.ok ? await res.json() : [];
  } catch {
    return [];
  }
}

async function mailTmJson(path, { method = 'GET', body, token } = {}) {
  const headers = { accept: 'application/json', 'user-agent': 'Mozilla/5.0' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(MAILTM_API + path, {
    method, headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`mail.tm ${path} ${res.status}: ${text.slice(0, 150)}`);
  try { return JSON.parse(text); } catch { return null; }
}

async function createMailTmInbox() {
  const doms = await mailTmJson('/domains');
  const items = Array.isArray(doms) ? doms : (doms?.['hydra:member'] || []);
  const domain = items[0]?.domain;
  if (!domain) throw new Error('mail.tm không có domain');
  const address = 'umo' + crypto.randomBytes(5).toString('hex') + '@' + domain;
  const password = 'Tm@' + crypto.randomBytes(6).toString('hex');
  await mailTmJson('/accounts', { method: 'POST', body: { address, password } });
  const tok = await mailTmJson('/token', { method: 'POST', body: { address, password } });
  return { provider: 'mailtm', address, local: address.split('@')[0], token: tok.token, password };
}

async function waitOtpMailTm(box, timeoutMs = OTP_TIMEOUT_MS) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await mailTmJson('/messages', { token: box.token });
      const arr = Array.isArray(r) ? r : (r?.['hydra:member'] || []);
      for (const m of arr) {
        const d = await mailTmJson('/messages/' + m.id, { token: box.token });
        const txt = (d.subject || '') + '\n' + (d.text || '');
        const mm = txt.match(/\b(\d{6})\b/);
        if (mm) return mm[1];
      }
    } catch { /* ignore */ }
    await sleep(4000);
  }
  return null;
}

async function waitOtp(local, known, timeoutMs = OTP_TIMEOUT_MS) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const rows = await inboxList(local);
    for (const m of rows || []) {
      const st = m?.storage || {};
      if (!st.key || known.has(st.key)) continue;
      try {
        const html = await (await fetch(`${INBOX_API}/getHtml?region=${encodeURIComponent(st.region)}&key=${encodeURIComponent(st.key)}`, { signal: AbortSignal.timeout(20000) })).text();
        const mm = html.match(/\b(\d{6})\b/);
        if (mm) return mm[1];
      } catch { /* ignore */ }
    }
    await sleep(4000);
  }
  return null;
}

async function login(email, otp) {
  for (let i = 0; i < 6; i++) {
    const code = await captcha();
    const r = await call('/saas-api/cloud-client/auth/login', {
      loginType: 'MAIL_CODE', account: email, captcha: code, authContent: otp,
    });
    log(`login (captcha ${code}):`, String(r.raw || '').slice(0, 180));
    if (r.json?.code === 0) return r.json.data || {};
  }
  return null;
}

let dbPool = null;
async function getDb() {
  if (!POOL) return null;
  if (!DB_URL) throw new Error('--pool cần DATABASE_URL hoặc --database-url');
  if (!dbPool) {
    const { default: pg } = await import('pg');
    dbPool = new pg.Pool({ connectionString: DB_URL });
    await dbPool.query(`CREATE TABLE IF NOT EXISTS ${DB_TABLE} (
      id BIGSERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      user_id TEXT,
      token TEXT,
      instance_id TEXT,
      instance_code TEXT,
      spu_name TEXT,
      expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    // tương thích pool cũ (id/email/token/user_id/created_at/taken_at/status)
    for (const ddl of [
      'ADD COLUMN IF NOT EXISTS instance_id TEXT',
      'ADD COLUMN IF NOT EXISTS instance_code TEXT',
      'ADD COLUMN IF NOT EXISTS spu_name TEXT',
      'ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ',
      'ADD COLUMN IF NOT EXISTS taken_at TIMESTAMPTZ',
      "ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'ready'",
    ]) await dbPool.query(`ALTER TABLE ${DB_TABLE} ${ddl}`);
  }
  return dbPool;
}

async function savePool(rec) {
  const db = await getDb();
  if (!db) return false;
  await db.query(
    `INSERT INTO ${DB_TABLE} (email, user_id, token, instance_id, instance_code, spu_name, expires_at, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'ready')
     ON CONFLICT (email) DO UPDATE SET
       user_id=EXCLUDED.user_id, token=EXCLUDED.token, instance_id=EXCLUDED.instance_id,
       instance_code=EXCLUDED.instance_code, spu_name=EXCLUDED.spu_name,
       expires_at=EXCLUDED.expires_at, status='ready', taken_at=NULL`,
    [rec.email, rec.userId, rec.token, rec.instanceId, rec.instanceCode, rec.spuName, rec.expiresAt],
  );
  return true;
}

async function claimOne(index) {
  const local = 'umo' + crypto.randomBytes(5).toString('hex') + Date.now().toString(36).slice(-4);
  let email = `${local}@inboxkitten.com`;
  const known = new Set((await inboxList(local)).map((m) => m?.storage?.key).filter(Boolean));
  log(`[${index}] ${email}`);

  let mailBox = null;
  if (!(await sendCode(email))) {
    log(`[${index}] ↻ inboxkitten lỗi, chuyển mail.tm...`);
    mailBox = await createMailTmInbox();
    email = mailBox.address;
    log(`[${index}] ${email}`);
    if (!(await sendCode(email))) throw new Error('send-code failed');
  }
  const otp = mailBox ? await waitOtpMailTm(mailBox) : await waitOtp(local, known);
  if (!otp) throw new Error('OTP timeout');
  log(`[${index}] OTP ${otp}`);

  const auth = await login(email, otp);
  if (!auth?.token) throw new Error('login failed');
  const userId = String(auth.userId || '');

  const recv = await call('/saas-api/cloud-client/user/receive-instance', {}, { token: auth.token, userId });

  // lấy thông tin máy trial (nếu có)
  let inst = null;
  try {
    const pg = await call('/saas-api/cloud-client/instance/subscribe-page', { pageNum: 1, pageSize: 10 }, { token: auth.token, userId });
    inst = (pg.json?.data?.list || [])[0] || null;
  } catch { /* ignore */ }

  const rec = {
    email, userId, token: auth.token,
    instanceId: inst ? String(inst.instanceId) : null,
    instanceCode: inst?.instanceCode || null,
    spuName: inst?.spuName || null,
    expiresAt: inst?.expTime ? new Date(inst.expTime).toISOString() : null,
    receive: recv.json,
  };
  fs.appendFileSync(OUT, `${email}|${userId}|${auth.token}${inst ? '|' + inst.instanceCode + '|' + inst.spuName + '|' + (inst.expTime ? new Date(inst.expTime).toISOString() : '') : ''}\n`);
  if (POOL) await savePool(rec);
  log(`[${index}] ✅ ${email} userId=${userId} ${inst ? 'máy ' + inst.instanceCode + ' (' + inst.spuName + ')' : 'no instance'}${POOL ? ' -> pool' : ''}`);
  return rec;
}

export { claimOne, savePool, call, captcha, sendCode, waitOtp, login };

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const results = [];
  for (let i = 1; i <= COUNT; i++) {
    try {
      results.push(await claimOne(i));
    } catch (e) {
      log(`[${i}] ❌ ${e.message}`);
      fs.appendFileSync(OUT, `# FAIL ${new Date().toISOString()} ${e.message}\n`);
    }
  }
  if (dbPool) await dbPool.end().catch(() => {});
  log(`Xong: ${results.length}/${COUNT} -> ${OUT}`);
}
