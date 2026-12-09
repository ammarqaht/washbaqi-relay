// Storage behind the relay. Both implementations only ever hold opaque ciphertext (base64) and metadata.
import { randomBytes } from 'node:crypto';

export class MemoryStore {
  #blobs = [];
  #snapshot = null;
  #salt = null;
  async init() {}
  async salt() { return (this.#salt ??= randomBytes(16).toString('base64')); }
  async push(blobs) {
    return blobs.map((b) => {
      const existing = this.#blobs.find((x) => x.batchId === b.batchId);
      if (existing) return existing.seq;
      const seq = this.#blobs.length + 1;
      this.#blobs.push({ ...b, seq });
      return seq;
    });
  }
  async pull(after, limit) { return this.#blobs.filter((b) => b.seq > after).slice(0, limit); }
  async maxSeq() { return this.#blobs.length; }
  async putSnapshot(blob, upToSeq) { this.#snapshot = { blob, upToSeq }; }
  async snapshot() { return this.#snapshot; }
}

export class PgStore {
  // TABLE_PREFIX puts this relay's tables beside others (and gives a clean slate by changing it).
  constructor(pool, prefix = process.env.TABLE_PREFIX ?? '') {
    const p = prefix.replace(/[^a-z0-9_]/gi, '');
    const rewrite = (q) => (typeof q === 'string' && p ? q.replace(/\b(blobs|meta)\b/g, `${p}$1`) : q);
    this.pool = {
      query: (q, v) => pool.query(rewrite(q), v),
      connect: async () => {
        const c = await pool.connect();
        return { query: (q, v) => c.query(rewrite(q), v), release: () => c.release() };
      },
    };
  }
  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS blobs (
        seq BIGSERIAL PRIMARY KEY,
        batch_id TEXT NOT NULL UNIQUE,
        device_id TEXT NOT NULL,
        ciphertext TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }
  async salt() {
    const fresh = randomBytes(16).toString('base64');
    await this.pool.query("INSERT INTO meta (key, value) VALUES ('salt', $1) ON CONFLICT DO NOTHING", [fresh]);
    return (await this.pool.query("SELECT value FROM meta WHERE key = 'salt'")).rows[0].value;
  }
  async push(blobs) {
    // One transaction under an advisory lock: sequence order equals commit order, so a puller's cursor never skips a blob.
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(1)');
      const seqs = [];
      for (const b of blobs) {
        await client.query(
          'INSERT INTO blobs (batch_id, device_id, ciphertext, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT (batch_id) DO NOTHING',
          [b.batchId, b.deviceId, b.ciphertext, b.createdAt]);
        seqs.push(Number((await client.query('SELECT seq FROM blobs WHERE batch_id = $1', [b.batchId])).rows[0].seq));
      }
      await client.query('COMMIT');
      return seqs;
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }
  async pull(after, limit) {
    const { rows } = await this.pool.query(
      'SELECT seq, batch_id, device_id, ciphertext, created_at FROM blobs WHERE seq > $1 ORDER BY seq LIMIT $2', [after, limit]);
    return rows.map((r) => ({ seq: Number(r.seq), batchId: r.batch_id, deviceId: r.device_id, ciphertext: r.ciphertext, createdAt: Number(r.created_at) }));
  }
  async maxSeq() { return Number((await this.pool.query('SELECT COALESCE(MAX(seq),0) AS m FROM blobs')).rows[0].m); }
  async putSnapshot(blob, upToSeq) {
    await this.pool.query("INSERT INTO meta (key, value) VALUES ('snapshot', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [JSON.stringify({ blob, upToSeq })]);
  }
  async snapshot() {
    const { rows } = await this.pool.query("SELECT value FROM meta WHERE key = 'snapshot'");
    return rows[0] ? JSON.parse(rows[0].value) : null;
  }
}
