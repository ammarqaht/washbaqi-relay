import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app.mjs';
import { MemoryStore } from './store.mjs';

const TOKEN = 'test-token-0123456789';
async function boot() {
  const server = createApp({ store: new MemoryStore(), token: TOKEN });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, token = TOKEN } = {}) => fetch(base + path, {
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { server, call };
}
const blob = (id) => ({ batchId: id, deviceId: 'A', ciphertext: 'AAAA', createdAt: 1 });

test('refuses requests without the token', async () => {
  const { server, call } = await boot();
  assert.equal((await call('/v1/pull', { token: null })).status, 401);
  assert.equal((await call('/v1/pull', { token: 'wrong-token-0123456789' })).status, 401);
  assert.equal((await call('/health', { token: null })).status, 200);
  server.close();
});

test('push is idempotent and pull is ordered after a sequence number', async () => {
  const { server, call } = await boot();
  assert.deepEqual(await (await call('/v1/push', { method: 'POST', body: [blob('1'), blob('2')] })).json(), [1, 2]);
  assert.deepEqual(await (await call('/v1/push', { method: 'POST', body: [blob('2'), blob('3')] })).json(), [2, 3]);
  const pulled = await (await call('/v1/pull?after=1')).json();
  assert.deepEqual(pulled.map((b) => b.seq), [2, 3]);
  assert.equal((await call('/v1/pull?after=0&limit=2').then((r) => r.json())).length, 2);
  server.close();
});

test('rejects malformed blobs and oversized batches', async () => {
  const { server, call } = await boot();
  assert.equal((await call('/v1/push', { method: 'POST', body: [{ batchId: 1 }] })).status, 400);
  assert.equal((await call('/v1/push', { method: 'POST', body: Array.from({ length: 501 }, (_, i) => blob(String(i))) })).status, 400);
  server.close();
});

test('salt is stable and snapshot round-trips', async () => {
  const { server, call } = await boot();
  const a = await (await call('/v1/salt')).json();
  assert.equal((await (await call('/v1/salt')).json()).salt, a.salt);
  assert.equal((await call('/v1/snapshot')).status, 404);
  assert.equal((await call('/v1/snapshot', { method: 'PUT', body: { blob: blob('s'), upToSeq: 7 } })).status, 400);
  await call('/v1/push', { method: 'POST', body: [blob('1'), blob('2')] });
  await call('/v1/snapshot', { method: 'PUT', body: { blob: blob('s'), upToSeq: 2 } });
  assert.equal((await (await call('/v1/snapshot')).json()).upToSeq, 2);
  server.close();
});

test('refuses to start without a strong token', () => {
  assert.throws(() => createApp({ store: new MemoryStore(), token: 'short' }));
});
