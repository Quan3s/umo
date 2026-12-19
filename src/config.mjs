/** Load config.json, merge với default, và các helper env. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULTS = {
  baseUrl: 'https://app.umocloud.com',
  salt: 'yrE=2EK=6GGqmTzeRpVE00AAdBiExPFedOTQO991fE5VWGIR',
  client: {
    cid: '50000',
    chnl: 'h5_cphone',
    cver: '1000000',
    locale: 'en-US',
    clientType: 'h5',
    clientCode: 'ae02b',
    tenantId: '242',
    clientBrandId: '108',
    userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36',
  },
  captcha: { ocr: true, maxRounds: 4, tesseract: 'tesseract', psm: ['8', '7', '13'], minLength: 4 },
  mailbox: {
    cloudflareDomain: '',
    cloudflareWsUrl: '',
    cloudflareMailFiles: [],
    inboxkittenApiBase: 'https://inboxkitten.com/api/v1/mail',
    inboxkittenDomain: 'inboxkitten.com',
    mailtmApiBase: 'https://api.mail.tm',
    otpPattern: '\\b(\\d{6})\\b',
    otpTimeoutMs: 180000,
  },
  database: { connectionString: '', table: 'umo_pool' },
  server: { port: 3003, apiKeys: ['sk-asynctas'], proxy: '' },
  proxy: '',
  output: { file: 'accounts.txt' },
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Merge sâu: giá trị trong `extra` thắng, object thì merge tiếp. */
export function merge(base, extra) {
  if (!isPlainObject(extra)) return base;
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) continue;
    base[k] = isPlainObject(v) && isPlainObject(base[k]) ? merge(base[k], v) : v;
  }
  return base;
}

export function loadConfig(file = path.join(ROOT, 'config.json')) {
  let fromFile = {};
  if (fs.existsSync(file)) {
    fromFile = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  return merge(structuredClone(DEFAULTS), fromFile);
}

/** API key: env (API_KEY/API_KEYS) thắng config.server.apiKeys. */
export function resolveApiKeys(config, env = process.env) {
  const raw = env.API_KEY || env.API_KEYS;
  if (raw) return raw.split(',').map((s) => s.trim()).filter(Boolean);
  return config.server?.apiKeys || [];
}

/** DATABASE_URL thắng config.database.connectionString. */
export function resolveDatabaseUrl(config, env = process.env) {
  return env.DATABASE_URL || config.database?.connectionString || '';
}
