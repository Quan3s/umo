#!/usr/bin/env node
/** CLI claim UMO: node umo-claim.mjs --count 1 [--pool] [--out accounts.txt] [--proxy ...]. */
import 'dotenv/config';
import fs from 'node:fs';
import { loadConfig } from './config.mjs';
import { UmoApi } from './api.mjs';
import { UmoPool } from './db.mjs';
import { createClaimer } from './claim.mjs';
import { clampInt } from './util.mjs';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const config = loadConfig(args.config);
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);

const count = clampInt(args.count, 1, 1000, 1);
const outFile = String(args.out || config.output?.file || 'accounts.txt');
const proxy = String(args.proxy || process.env.UMO_PROXY || config.proxy || '');
const otpTimeoutMs = args['otp-timeout']
  ? Number(args['otp-timeout'])
  : Number(config.mailbox?.otpTimeoutMs || 180000);

const wantPool = args['no-pool'] ? false : Boolean(args.pool) || process.env.UMO_POOL === '1';
const dbUrl = args['database-url'] || process.env.DATABASE_URL || config.database?.connectionString || '';
let pool = null;
if (wantPool) {
  if (!dbUrl) throw new Error('--pool cần DATABASE_URL hoặc --database-url');
  pool = await new UmoPool({ connectionString: dbUrl, table: args.table || config.database?.table }).init();
}

const cfg = { ...config, mailbox: { ...config.mailbox, otpTimeoutMs } };
const api = new UmoApi({
  baseUrl: cfg.baseUrl,
  salt: cfg.salt,
  client: cfg.client,
  captcha: cfg.captcha,
  proxy,
  log,
});
const claimer = createClaimer({ config: cfg, api, pool, outFile, log });

let ok = 0;
try {
  for (let i = 1; i <= count; i++) {
    try {
      await claimer.claimOne(i);
      ok++;
    } catch (e) {
      log(`[${i}] ❌ ${e.message}`);
      fs.appendFileSync(outFile, `# FAIL ${new Date().toISOString()} ${e.message}\n`);
    }
  }
  log(`Xong: ${ok}/${count} -> ${outFile}`);
} finally {
  await pool?.close();
}
