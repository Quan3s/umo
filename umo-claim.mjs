#!/usr/bin/env node
/**
 * UMOCloud claim tool (app.umocloud.com h5app v2).
 *
 * Flow: captcha ảnh (OCR tesseract, thử nhiều đáp án) -> gửi mã
 *       -> đọc OTP (inboxkitten, fallback mail.tm) -> captcha -> login
 *       -> receive-instance (trial) -> lưu pool.
 *
 * Dùng:
 *   node umo-claim.mjs --count 1 --out accounts.txt
 *   node umo-claim.mjs --count 1 --pool --proxy socks5://ip:1080
 */
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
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
let PROXY = arg('proxy', process.env.UMO_PROXY || '');
function setProxy(p) { PROXY = String(p || ''); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);

/** Java-style URL encode như objectToQueryString của app. */
function jenc(v) {
  return encodeURIComponent(String(v))
    .replace(/%20/g, '+')
    .replace(/[!'()~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function commonParams(userId = '', cuid = '') {
  const ts = String(Date.now());
  const id = cuid || ts + String(Math.floor(1000000 + Math.random() * 9000000)) + 'ae02b';
  return { cuid: id, ts, userId: String(userId || ''), cid: '50000', chnl: 'h5_cphone', cver: '1000000', locale: 'en-US', clientType: 'h5' };
}

function sign(params) {
  const q = Object.keys(params).sort((a, b) => a.localeCompare(b)).map((k) => `${jenc(k)}=${jenc(params[k])}`).join('&');
  return crypto.createHash('md5').update(q + SALT, 'utf8').digest('hex').slice(4, 20);
}

/**
 * Gọi API. `cuid` để giữ nguyên captcha session giữa nhiều lần thử đáp án.
 * Trả {json/raw/image, cuid}.
 */
async function call(path, data = {}, { token = null, userId = '', cuid = '' } = {}) {
  const params = { ...commonParams(userId, cuid), ...data };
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
  const body = new URLSearchParams(params).toString();

  let buf;
  if (PROXY) {
    buf = await new Promise((resolve, reject) => {
      const curlArgs = ['-sS', '-m', '30', '-x', PROXY, '-X', 'POST', BASE + path];
      for (const [k, v] of Object.entries(headers)) curlArgs.push('-H', `${k}: ${v}`);
      curlArgs.push('--data', body);
      const child = spawn('curl', curlArgs, { stdio: ['ignore', 'pipe', 'ignore'] });
      const chunks = [];
      child.stdout.on('data', (d) => chunks.push(d));
      child.on('error', reject);
      child.on('close', () => resolve(Buffer.concat(chunks)));
    });
  } else {
    const res = await fetch(BASE + path, { method: 'POST', headers, body });
    buf = Buffer.from(await res.arrayBuffer());
  }

  const text = buf.toString('utf8');
  const base = { cuid: params.cuid };
  if (buf[0] === 0xff && buf[1] === 0xd8) return { ...base, image: buf };
  try { return { ...base, json: JSON.parse(text), raw: text }; } catch { return { ...base, raw: text }; }
}

async function ocrCandidates(buf) {
  const variants = [buf];
  try {
    const { default: sharp } = await import('sharp');
    const base = sharp(buf).grayscale().resize({ width: 400 });
    variants.push(await base.clone().toBuffer());
    variants.push(await base.clone().normalize().threshold(140).toBuffer());
    variants.push(await base.clone().normalize().threshold(175).toBuffer());
    variants.push(await base.clone().normalize().threshold(110).toBuffer());
  } catch { /* dùng ảnh gốc */ }

  const out = new Set();
  const file = '/tmp/umo-captcha.jpg';
  for (const img of variants) {
    fs.writeFileSync(file, img);
    for (const psm of ['8', '7', '13']) {
      for (const wl of ['0123456789', 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789']) {
        try {
          const { stdout } = await execFileAsync('tesseract', [file, 'stdout', '--psm', psm, '-c', `tessedit_char_whitelist=${wl}`]);
          const code = stdout.replace(wl === '0123456789' ? /[^0-9]/g : /[^A-Za-z0-9]/g, '');
          if (code.length >= 4) out.add(code.slice(0, 8));
        } catch { /* ignore */ }
      }
    }
  }
  return [...out];
}

/** Lấy captcha + candidates (cùng cuid). */
async function captcha() {
  const r = await call('/saas-api/cloud-client/auth/get-captcha', { type: 'mail' });
  if (!r.image) throw new Error(`get-captcha${PROXY ? ' (proxy ' + PROXY + ')' : ''}: ${String(r.raw || 'empty response').slice(0, 120)}`);
  return { cuid: r.cuid, candidates: await ocrCandidates(r.image) };
}

/**
 * Thử lần lượt các đáp án OCR trên cùng captcha.
 * Trả response đầu tiên không phải "captcha sai" (hoặc null nếu hết lượt).
 */
async function tryCaptcha(path, buildData, { token = null, userId = '', label = 'call' } = {}) {
  for (let round = 0; round < 4; round++) {
    const { cuid, candidates } = await captcha();
    if (!candidates.length) continue;
    for (const code of candidates) {
      const r = await call(path, buildData(code), { token, userId, cuid });
      const raw = String(r.raw || '');
      if (r.json?.code === 1009000003) continue; // sai captcha -> thử đáp án khác
      log(`${label} (captcha ${code}):`, raw.slice(0, 140));
      return r;
    }
  }
  return null;
}

/** Gửi mã: trả 'ok' | 'mail' (captcha đúng nhưng mail lỗi) | 'fail'. */
async function sendCode(email) {
  const r = await tryCaptcha(
    '/saas-api/cloud-client/auth/send-verification-code',
    (code) => ({ account: email, accountType: 'mail', scene: '1', captcha: code }),
    { label: 'send-code' },
  );
  if (!r) return 'fail';
  if (r.json?.code === 0) return 'ok';
  if (/status":500|Internal Server Error/.test(String(r.raw || ''))) return 'mail';
  return 'fail';
}

async function login(email, otp) {
  const r = await tryCaptcha(
    '/saas-api/cloud-client/auth/login',
    (code) => ({ loginType: 'MAIL_CODE', account: email, captcha: code, authContent: otp }),
    { label: 'login' },
  );
  return r?.json?.code === 0 ? (r.json.data || {}) : null;
}

// ---------------- mailbox ----------------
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
  if (!res.ok) throw new Error(`mail.tm ${path} ${res.status}: ${text.slice(0, 120)}`);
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
  return { provider: 'mailtm', address, token: tok.token, password };
}

async function waitOtpMailTm(box, timeoutMs = OTP_TIMEOUT_MS) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await mailTmJson('/messages', { token: box.token });
      const arr = Array.isArray(r) ? r : (r?.['hydra:member'] || []);
      for (const m of arr) {
        const d = await mailTmJson('/messages/' + m.id, { token: box.token });
        const mm = ((d.subject || '') + '\n' + (d.text || '')).match(/\b(\d{6})\b/);
        if (mm) return mm[1];
      }
    } catch { /* ignore */ }
    await sleep(4000);
  }
  return null;
}

// ---------------- pool ----------------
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

// ---------------- main ----------------
async function claimOne(index) {
  const local = 'umo' + crypto.randomBytes(5).toString('hex') + Date.now().toString(36).slice(-4);
  let email = `${local}@inboxkitten.com`;
  const known = new Set((await inboxList(local)).map((m) => m?.storage?.key).filter(Boolean));
  log(`[${index}] ${email}`);

  let mailBox = null;
  let sent = await sendCode(email);
  if (sent !== 'ok') {
    log(`[${index}] ↻ inboxkitten lỗi (${sent}), chuyển mail.tm...`);
    mailBox = await createMailTmInbox();
    email = mailBox.address;
    log(`[${index}] ${email}`);
    sent = await sendCode(email);
  }
  if (sent !== 'ok') throw new Error('send-code failed');

  const otp = mailBox ? await waitOtpMailTm(mailBox) : await waitOtp(local, known);
  if (!otp) throw new Error('OTP timeout');
  log(`[${index}] OTP ${otp}`);

  const auth = await login(email, otp);
  if (!auth?.token) throw new Error('login failed');
  const userId = String(auth.userId || '');

  const recv = await call('/saas-api/cloud-client/user/receive-instance', {}, { token: auth.token, userId });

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

/**
 * Dùng account có sẵn (email|userId|token) để nhận instance trial,
 * không tạo account mới.
 */
async function claimExisting(account) {
  const parts = String(account || '').split('|');
  const email = parts[0];
  const userId = parts[1];
  const token = parts[2];
  if (!email || !userId || !token) throw new Error('account phải là email|userId|token');

  const recv = await call('/saas-api/cloud-client/user/receive-instance', {}, { token, userId });

  let inst = null;
  try {
    const pgRes = await call('/saas-api/cloud-client/instance/subscribe-page', { pageNum: 1, pageSize: 10 }, { token, userId });
    inst = (pgRes.json?.data?.list || [])[0] || null;
  } catch { /* ignore */ }

  const rec = {
    email, userId, token,
    instanceId: inst ? String(inst.instanceId) : null,
    instanceCode: inst?.instanceCode || null,
    spuName: inst?.spuName || null,
    expiresAt: inst?.expTime ? new Date(inst.expTime).toISOString() : null,
    receive: recv.json,
  };
  if (POOL) await savePool(rec);
  log(`✅ existing ${email} ${inst ? 'máy ' + inst.instanceCode + ' (' + inst.spuName + ')' : 'no instance'}`);
  return rec;
}

export { claimOne, claimExisting, savePool, call, captcha, sendCode, login, setProxy };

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
