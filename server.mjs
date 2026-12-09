import { createApp } from './app.mjs';
import { MemoryStore, PgStore } from './store.mjs';

const token = process.env.SYNC_TOKEN;
const port = Number(process.env.PORT ?? 8080);

let store;
if (process.env.DATABASE_URL) {
  const { default: pg } = await import('pg');
  store = new PgStore(new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 }));
} else {
  console.warn('DATABASE_URL not set: using MEMORY storage. Data is lost on restart. Do not use in production.');
  store = new MemoryStore();
}
await store.init();
const server = createApp({ store, token });
server.requestTimeout = 30_000;
server.headersTimeout = 10_000;
server.maxHeadersCount = 40;
server.listen(port, () => console.log(`washbaqi relay listening on :${port}`));
