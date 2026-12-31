# Embed Sendock or develop locally

Use Node.js 24, Bun 1.4.5 and Docker Compose v2 or newer. The workspaces export built ESM and declarations; build before importing them. These examples run from the repository root, not npm.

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
NODE_ENV=development bun run seed:dev
bun run dev
```

This watches TypeScript, the API (default `SENDOCK_HOST=127.0.0.1`, `PORT=3000`) and the worker. Use the [quickstart](../README.md) request from a shell with the same key. Ctrl-C stops the watchers. Run migrations once, before starting processes, never per request or on import. The seed requires `NODE_ENV=development`, a loopback or Compose `postgres` host, a database named `sendock_dev` (no URL parameters) and a 64-character lowercase hexadecimal key. It is a separate CLI, never an API or worker startup fallback. Never use the fixture domain or Compose database password outside local development.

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

Mount before any global JSON parser to retain the adapter's size limit and error format. The router adds `/emails`, `/suppressions`, `/domains` and `/api-keys` and their resource routes, not another version prefix. Migrate the same database used by the worker. The HTTP process has no dependency on a live queue or SMTP connection.

By default each request looks up the bearer token's SHA-256 digest. To integrate another identity system, inject an async `auth(token)` returning `{ organizationId, permissions }` or `null`. This **replaces** key verification. Validate issuer, membership, permissions and revocation in the host; never trust a caller-supplied organization. The optional `logger.error(event)` and `metrics.increment(event, source)` hooks take bounded names only. For a host-owned Prometheus counter with labels `event` and `source`, pass `metrics: { increment: (event, source) => counter.inc({event, source}) }`. Count API acceptances, dispatch outcomes and unique provider events separately. A submission and subsequent Send notification are different observations, not two messages. This is operational telemetry, not a billable ledger or a complete count of database transitions.

## Dashboard and developer credentials

Keep the default bearer API for developer keys. Mount a **separate** dashboard adapter if the host has its own authenticated users. A host may instead call the core services directly. The following illustrates host-provided functions, not a bundled sign-in system:

```ts
import { dashboardAuth } from "@sendock/core";

const dashboard = createSendock({
  database,
  auth: dashboardAuth(
    verifySessionBearer, // token -> verified subject or null
    async (subject) => {
      const member = await currentMembership(subject); // server-side lookup, not a request field
      if (!member) return null;
      return {
        organizationId: member.organizationId,
        permissions: permissionsForRole(member.role),
      };
    },
  ),
  authorize: async (grant, permission) => policyAllows(grant.organizationId, permission),
});
app.use("/internal/mail/v1", expressAdapter(dashboard));
```

The Express adapter extracts a bearer token, not cookies. A cookie-based host must validate sessions and CSRF itself. Check active membership every request and map roles to [explicit grants](api-keys.md#permissions). `authorize` is optional, evaluated per granted permission and can **only remove** permissions, including for key issuance. A grant may carry `expiresAt` and a sending-only `domainId`; do not grant key management to users who should not mint durable credentials. Don't fall back to another authentication method after a failed session check. Keys issued via the dashboard work on the developer mount.

## DNS and provider extensions

```ts
const managed = createSendock({
  database,
  resolver: async (name, type) => lookupRecords(name, type),
  dnsTimeoutMs: 5000,
  providerDns: (name) => [
    { type: "CNAME", name: `selector._domainkey.${name}`, expected: "signer.example.test" },
  ],
});
const registration = await managed.domains.register({ name: "news.example.test" }, { token });
const check = await managed.domains.verify(registration.id, { token });
```

This example assumes a controlled fixture or host resolver. Default lookups use Node DNS; a custom resolver returns one string per record (join TXT chunks, lowercase CNAME targets without a final dot, MX as `priority target`). Return an empty list or throw `ENODATA`/`ENOTFOUND` for absence. Other errors and the five-second default deadline count as temporary failures. Bound your own underlying I/O too; a timeout stops waiting, not arbitrary host work.

`providerDns` declares additional required records. Omit it for generic SMTP. Keep it consistent on every management mount; an unconfigured mount cannot clear an established provider requirement. Disable and recheck existing registrations before switching policies. Workers use the persisted results, not live DNS. See [verification semantics](domains.md).

## Embed SES instead of SMTP

Only the SES host needs the optional provider package. Use the same settings and database for API and worker. For a separate HTTP process use `createSendock({database, providerDomains: ses.domains})` with the management role; no queue or feedback reader is needed there. The following uses a host-owned queue and database and assumes [AWS setup](ses.md) is complete:

```ts
import { sesProvider } from "@sendock/provider-ses";
import { startFeedback } from "@sendock/provider-ses/feedback";
import { createWorker } from "@sendock/worker";

const settings = { region: "us-east-1", configurationSet: "receipts" };
const ses = sesProvider(settings);
const service = createSendock({ database, queue, provider: ses, logger, metrics });
const feedback = startFeedback({ ...settings, topicArn, queueUrl }, service.ingest, service.report);
const worker = createWorker(service);
// Shutdown after stopping intake:
await worker.close();
await feedback.close();
ses.close();
// Close host queue, clients and pool last.
```

Inject an SDK v3 `SESv2Client` with matching Region and `maxAttempts: 1` as `sesProvider({ ...settings, client })`; for SQS pass a separate `client` to `startFeedback`. Injected clients are caller-owned. Never point at untrusted endpoints. Importing either module starts nothing. Feedback is a privileged adapter path, **not** an Express route. Other providers implement `Provider.send` (one recipient), optionally expose `policy` and `domains` for matching readiness, and supply authenticated, normalized events using the private handoff correlation ID. Do not create a retry loop in the adapter.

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
