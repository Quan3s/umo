#!/usr/bin/env node
/** UMO claim API + pool: POST /claim, GET /register, GET /health, GET /logs, dashboard tại /. */
import 'dotenv/config';
import express from 'express';
import { loadConfig, resolveApiKeys, resolveDatabaseUrl } from './config.mjs';
import { UmoApi } from './api.mjs';
import { UmoPool } from './db.mjs';
import { createClaimer } from './claim.mjs';
import { shareAccount } from './share.mjs';
import { renderDashboard } from './dashboard.mjs';
import * as logbus from './logbus.mjs';

const VERSION = '2.0.0';
logbus.install();

const config = loadConfig();
const PORT = Number(process.env.PORT || config.server?.port || 3001);
const API_KEYS = resolveApiKeys(config);
const DEFAULT_PROXY = process.env.UMO_PROXY || config.server?.proxy || config.proxy || '';
const dbUrl = resolveDatabaseUrl(config);
const table = config.database?.table || 'umo_pool';

let pool = null;
if (dbUrl) {
  pool = await new UmoPool({ connectionString: dbUrl, table }).init();
  console.log(`[umo] pool DB sẵn sàng (bảng ${table})`);
  setInterval(() => pool.cleanup().catch(() => {}), 10 * 60_000).unref?.();
} else {
  console.warn('[umo] chưa có DATABASE_URL - /register sẽ không dùng được');
}
if (!API_KEYS.length) console.warn('[umo] chưa cấu hình API key - mọi endpoint cần key sẽ bị từ chối');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

function requireKey(req, res, next) {
  const key = String(req.headers['x-api-key'] || req.query.apikey || req.query.token || '');
  if (!API_KEYS.includes(key)) return res.status(401).json({ ok: false, error: 'invalid api key' });
  next();
}

/** Mỗi request claim dùng client riêng để proxy không bị race giữa các request. */
function apiFor(proxy) {
  return new UmoApi({
    baseUrl: config.baseUrl,
    salt: config.salt,
    client: config.client,
    captcha: config.captcha,
    proxy: proxy || DEFAULT_PROXY,
    log: console.log,
  });
}

app.get('/', (_req, res) => res.type('html').send(renderDashboard()));

app.get('/health', async (_req, res) => {
  const stats = pool ? await pool.stats().catch(() => null) : null;
  res.json({
    ok: true,
    version: VERSION,
    pool: stats || { total: 0, ready: 0, taken: 0, expired: 0 },
    db: Boolean(pool),
    table: pool ? table : null,
    proxy: Boolean(DEFAULT_PROXY),
    uptime: Math.round(process.uptime()),
  });
});

app.get('/logs', requireKey, (req, res) => {
  res.json({ ok: true, logs: logbus.tail(req.query.lines || 150) });
});

app.post('/claim', requireKey, async (req, res) => {
  const body = req.body || {};
  const account = String(body.account || (body.email && body.password ? `${body.email}|${body.password}` : ''));
  const claimer = createClaimer({
    config,
    api: apiFor(body.proxy),
    pool,
    outFile: config.output?.file,
    log: console.log,
  });
  try {
    const rec = account.split('|').length >= 3
      ? await claimer.claimExisting(account)
      : await claimer.claimOne(1);
    res.json({ ok: true, ...rec });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/register', requireKey, async (_req, res) => {
  if (!pool) return res.status(503).json({ ok: false, error: 'pool umo chưa bật (cần DATABASE_URL)' });
  try {
    const row = await pool.takeOldest();
    if (!row) return res.status(503).json({ ok: false, error: 'pool umo chưa có account đủ điều kiện' });
    res.type('text/plain').send(`${row.email}|${row.user_id ?? ''}|${row.token ?? ''}\n`);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Tạo share code (hoặc share thẳng cho account nhận) từ account đã claim.
app.post('/share', requireKey, async (req, res) => {
  const body = req.body || {};
  try {
    const result = await shareAccount({
      api: apiFor(body.proxy),
      account: String(body.account || ''),
      instanceIds: body.instanceIds,
      hours: body.hours,
      receiverAccount: body.receiverAccount,
      log: console.log,
    });
    res.json({ ok: result.ok, ...result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.use((_req, res) => res.status(404).json({ ok: false, error: 'not found' }));

const server = app.listen(PORT, '0.0.0.0', () => console.log(`[umo-api] listening 0.0.0.0:${PORT}`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    console.log(`[umo-api] ${sig} - đóng...`);
    server.close();
    await pool?.close();
    process.exit(0);
  });
}
