/** Pool UMO trong PostgreSQL: schema, upsert, phát account cũ nhất, thống kê, cleanup. */
import pg from 'pg';
import { assertIdentifier } from './util.mjs';

const DDL_COLUMNS = [
  'ADD COLUMN IF NOT EXISTS instance_id TEXT',
  'ADD COLUMN IF NOT EXISTS instance_code TEXT',
  'ADD COLUMN IF NOT EXISTS spu_name TEXT',
  'ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ',
  'ADD COLUMN IF NOT EXISTS taken_at TIMESTAMPTZ',
  "ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'ready'",
];

export class UmoPool {
  constructor({ connectionString, table = 'umo_pool' }) {
    if (!connectionString) throw new Error('UmoPool cần connectionString');
    this.table = assertIdentifier(table);
    this.pool = new pg.Pool({ connectionString });
  }

  async init() {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS ${this.table} (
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
    for (const ddl of DDL_COLUMNS) await this.pool.query(`ALTER TABLE ${this.table} ${ddl}`);
    return this;
  }

  /** Lưu account vừa claim; account đã có thì update và đưa về ready. */
  async save(rec) {
    await this.pool.query(
      `INSERT INTO ${this.table} (email, user_id, token, instance_id, instance_code, spu_name, expires_at, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'ready')
       ON CONFLICT (email) DO UPDATE SET
         user_id=EXCLUDED.user_id, token=EXCLUDED.token, instance_id=EXCLUDED.instance_id,
         instance_code=EXCLUDED.instance_code, spu_name=EXCLUDED.spu_name,
         expires_at=EXCLUDED.expires_at, status='ready', taken_at=NULL`,
      [rec.email, rec.userId, rec.token, rec.instanceId, rec.instanceCode, rec.spuName, rec.expiresAt],
    );
  }

  /** Lấy account ready cũ nhất (chưa hết hạn) và đánh dấu taken. Null nếu pool rỗng. */
  async takeOldest() {
    const { rows } = await this.pool.query(
      `WITH picked AS (
         SELECT id FROM ${this.table}
         WHERE (status='ready' OR status IS NULL)
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED
       )
       UPDATE ${this.table} t SET taken_at=NOW(), status='taken' FROM picked p
       WHERE t.id = p.id
       RETURNING t.email, t.user_id, t.token, t.instance_code, t.spu_name, t.expires_at`,
    );
    return rows[0] || null;
  }

  async stats() {
    const { rows } = await this.pool.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status='ready' OR status IS NULL)::int AS ready,
              COUNT(*) FILTER (WHERE status='taken')::int AS taken,
              COUNT(*) FILTER (WHERE expires_at IS NOT NULL AND expires_at < NOW())::int AS expired
       FROM ${this.table}`,
    );
    return rows[0] || { total: 0, ready: 0, taken: 0, expired: 0 };
  }

  /** Xoá account đã hết hạn. */
  async cleanup() {
    const { rowCount } = await this.pool.query(
      `DELETE FROM ${this.table} WHERE expires_at IS NOT NULL AND expires_at < NOW()`,
    );
    return rowCount;
  }

  async close() {
    await this.pool.end().catch(() => {});
  }
}
