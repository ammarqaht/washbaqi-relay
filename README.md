# Washbaqi relay

A dumb encrypted blob store. It never sees plaintext: devices encrypt with a key derived from your passphrase.

## Run locally
    cd relay && npm install && SYNC_TOKEN=$(openssl rand -hex 32) node server.mjs   # in-memory store
    npm test

## Deploy (owner runs these; Claude does not deploy)
1. Create a Postgres database on CranL and note `DATABASE_URL`.
2. Create the app from `relay/` (it has a Dockerfile). Set env: `SYNC_TOKEN` (long random, 32+ chars), `DATABASE_URL`, `PORT`.
3. Check: `curl https://YOUR-HOST/health`.
4. In the app: Settings > Sync, enter `https://YOUR-HOST`, the token, and a passphrase. Use the same three on every device.
5. Rollback: redeploy the previous image. Data lives in Postgres; back it up with `pg_dump`.

Keep the passphrase safe: it cannot be recovered. Lose it and the relay data is unreadable (local data is unaffected).

The relay speaks plain HTTP: put it behind TLS only (CranL provides HTTPS). The app refuses non-https addresses. To rotate the token, change `SYNC_TOKEN` and update it on every device.

