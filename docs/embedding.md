# Embed Sendock or develop locally

Use Node.js 24, Bun 1.4.5 and Docker Compose with Buildx. The workspaces export built ESM and declarations; build before importing them. These examples run from the repository root, not npm.

## Run the processes from source

Use this instead of starting the full stack, or stop the Compose API and worker first. Use only a disposable local database and Mailpit.

```sh
bun install --frozen-lockfile
export SENDOCK_DEV_KEY="$(openssl rand -hex 32)"
export DATABASE_URL=postgres://sendock:local-only@127.0.0.1:55432/sendock_dev
export REDIS_URL=redis://127.0.0.1:56379
export SMTP_HOST=127.0.0.1 SMTP_PORT=1025
docker compose up -d --wait postgres redis mailpit
bun run migrate
bun run seed:dev
bun run dev
```

This watches TypeScript, the API (default `SENDOCK_HOST=127.0.0.1`, `PORT=3000`) and the worker. Use the [quickstart](../README.md) request from a shell with the same key. Ctrl-C stops the watchers. Run migrations once, before starting processes, never per request or on import. The seed requires a database named `sendock_dev` and a 64-character lowercase hexadecimal key. Never use the fixture domain or Compose database password outside local development.

## Mount in Express 5

The [executable example](../examples/embedded/src/index.ts) listens on loopback port 3001 by default. For an existing app with a host-owned node-postgres pool:

```ts
import { createSendock } from "@sendock/core";
import { postgresDatabase } from "@sendock/database";
import { expressAdapter } from "@sendock/express";

const database = postgresDatabase(pool);
const sendock = createSendock({ database });
app.use("/api/sendock/v1", expressAdapter(sendock));
```

Mount before any global JSON parser to retain the adapter's size limit and error format. The router adds `/emails` and `/emails/:id`, not another version prefix. Migrate the same database used by the worker. The HTTP process has no dependency on a live queue or SMTP connection.

By default each request looks up the bearer token's SHA-256 digest. To integrate another identity system, inject an async `auth(token)` returning `{ organizationId, permissions }` or `null`. This **replaces** key verification. Validate issuer, membership, permissions and revocation in the host; never trust a caller-supplied organization. The optional `logger.error(event)` and `metrics.increment(event)` hooks take fixed event names only.

## Run a dedicated worker

Reuse the Compose worker or build a separate process with its own pool and validated configuration:

```ts
import { createSendock } from "@sendock/core";
import { postgresDatabase } from "@sendock/database";
import { smtpProvider } from "@sendock/provider-smtp";
import { bullQueue } from "@sendock/queue";
import { createWorker } from "@sendock/worker";

const queue = bullQueue("redis://127.0.0.1:56379");
const worker = createWorker(
  createSendock({
    database: postgresDatabase(pool),
    queue,
    provider: smtpProvider({ host: "127.0.0.1", port: 1025 }),
  }),
  { concurrency: 5 },
);

async function shutdown() {
  await worker.close();
  await queue.close();
  await pool.end();
}
```

Register shutdown with the host's lifecycle. `worker.close()` drains its relay and closes its consumer, not the injected publisher or pool. The SMTP adapter uses non-pooled transports. Stop accepting HTTP requests before closing the API's pool. See [standalone composition](../apps/runtime/src/index.ts) and [worker entry point](../apps/worker/src/index.ts).

Use a dedicated Redis database per Sendock installation. The dispatch queue name is fixed. Configure Redis with `noeviction`; do not share queue keys across independent PostgreSQL databases.
