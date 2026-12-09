import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

const MAX_BODY = 12 * 1024 * 1024; // snapshots can be a few MB of ciphertext
const MAX_BATCH = 500;

function safeEqual(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) { const e = new Error('too large'); e.status = 413; throw e; }
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const validBlob = (b) => b && typeof b.batchId === 'string' && b.batchId.length > 0 && b.batchId.length <= 200
  && typeof b.deviceId === 'string' && b.deviceId.length <= 200
  && typeof b.ciphertext === 'string' && Number.isFinite(b.createdAt);

/** Builds the HTTP handler. `token` is the shared secret; without it every request is refused. */
export function createApp({ store, token }) {
  if (!token || token.length < 16) throw new Error('SYNC_TOKEN must be set (16+ characters)');
  const fails = new Map();
  return createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/health') return send(200, { ok: true });
      const auth = req.headers.authorization ?? '';
      const ip = req.socket.remoteAddress ?? '?';
      const f = fails.get(ip);
      if (f && f.count >= 10 && Date.now() - f.at < 60_000) return send(429, { error: 'slow down' });
      if (!auth.startsWith('Bearer ') || !safeEqual(auth.slice(7), token)) {
        fails.set(ip, { count: (f && Date.now() - f.at < 60_000 ? f.count : 0) + 1, at: Date.now() });
        return send(401, { error: 'unauthorized' });
      }

      if (req.method === 'GET' && url.pathname === '/v1/salt') return send(200, { salt: await store.salt() });
      if (req.method === 'POST' && url.pathname === '/v1/push') {
        const blobs = JSON.parse(await readBody(req));
        if (!Array.isArray(blobs) || blobs.length > MAX_BATCH || !blobs.every(validBlob)) return send(400, { error: 'bad blobs' });
        return send(200, await store.push(blobs));
      }
      if (req.method === 'GET' && url.pathname === '/v1/pull') {
        const after = Math.max(0, Number.parseInt(url.searchParams.get('after') ?? '0', 10) || 0);
        const limit = Math.min(500, Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '200', 10) || 200));
        return send(200, await store.pull(after, limit));
      }
      if (req.method === 'PUT' && url.pathname === '/v1/snapshot') {
        const { blob, upToSeq } = JSON.parse(await readBody(req));
        if (!validBlob(blob) || !Number.isInteger(upToSeq) || upToSeq < 0) return send(400, { error: 'bad snapshot' });
        if (upToSeq > await store.maxSeq()) return send(400, { error: 'upToSeq beyond log' });
        await store.putSnapshot(blob, upToSeq);
        return send(200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/v1/snapshot') {
        const s = await store.snapshot();
        return s ? send(200, s) : send(404, { error: 'none' });
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      if (e instanceof SyntaxError) return send(400, { error: 'bad json' });
      return send(e.status ?? 500, { error: e.status ? e.message : 'server error' });
    }
  });
}
