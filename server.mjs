#!/usr/bin/env node
/**
 * UMOCloud claim API + pool.
 *
 *   POST /claim     -> reg/login/claim 1 account mới, lưu pool
 *   GET  /register  -> lấy account cũ nhất khỏi pool (email|userId|token)
 *   GET  /health    -> trạng thái pool
 *
 * Env: DATABASE_URL, API_KEY (mặc định asynctas), PORT (3001), UMO_DB_TABLE (umo_pool)
 */
import 'dotenv/config';
import express from 'express';
import pg from 'pg';
import { claimOne, claimExisting, savePool, setProxy } from './umo-claim.mjs';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

const PORT = Number(process.env.PORT || 3001);
const TABLE = process.env.UMO_DB_TABLE || 'umo_pool';
const API_KEY = process.env.API_KEY || process.env.API_KEYS || 'sk-asynctas';

if (!process.env.DATABASE_URL) {
  console.error('[umo-api] cần DATABASE_URL');
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

await pool.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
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
]) await pool.query(`ALTER TABLE ${TABLE} ${ddl}`);

function requireKey(req, res, next) {
  const key = String(req.headers['x-api-key'] || req.query.apikey || '');
  if (key !== API_KEY) return res.status(401).json({ ok: false, error: 'invalid api key' });
  next();
}

app.get('/health', async (_req, res) => {
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS ready FROM ${TABLE} WHERE status='ready' OR status IS NULL`);
  res.json({ ok: true, pool: rows[0]?.ready || 0 });
});

app.post('/claim', requireKey, async (req, res) => {
  try {
    setProxy((req.body && req.body.proxy) || process.env.UMO_PROXY || '');
    const account = String((req.body && req.body.account) || '');
    // account dạng email|userId|token -> dùng account có sẵn, không reg mới
    const rec = account.split('|').length >= 3 ? await claimExisting(account) : await claimOne(1);
    res.json({ ok: true, ...rec });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/register', requireKey, async (_req, res) => {
  const { rows } = await pool.query(
    `WITH picked AS (
       SELECT id FROM ${TABLE}
       WHERE status='ready' OR status IS NULL
       ORDER BY created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE ${TABLE} t SET taken_at=NOW(), status='taken' FROM picked p WHERE t.id = p.id
     RETURNING t.email, t.user_id, t.token, t.instance_code, t.spu_name, t.expires_at`,
  );
  const row = rows[0];
  if (!row) return res.status(503).json({ ok: false, error: 'pool rỗng' });
  res.type('text/plain').send(`${row.email}|${row.user_id}|${row.token}\n`);
});

app.listen(PORT, '0.0.0.0', () => console.log(`[umo-api] listening 0.0.0.0:${PORT}`));
