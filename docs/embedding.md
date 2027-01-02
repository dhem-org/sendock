# Embed Sendock or develop locally

Use Node.js 24 and ESM. Bun 1.4.5 can also install the archive and run the HTTP mount; use Node for production unless you have tested your complete stack on Bun. Review [licensing](licensing.md) before integrating. For an independent HTTP client use the MIT [sendock SDK](sdk-node.md) instead.

## Install in another project

One package, `@sendock/backend`, contains the native API, contracts, adapters, workers and SQL migrations. No other Sendock package, private registry or checkout is needed at runtime. Build from the Sendock repository root with Bun, Node and npm:

```sh
bun install --frozen-lockfile
bun run backend:pack
# Or rebuild and verify two disposable external installations:
bun run backend:check
```

For [marketing](marketing.md), also configure the [second delivery lane](marketing-runtime.md). A `sendingRule` receives the persisted classification at claim. Host `marketing(query, organizationId)` returns `enabled` for dispatch, `contactLimit`, `monthlyLimit`, `sharedLimit`, `reservation`, and optionally `periodUsed` (marketing consumption when the host period differs from UTC month). Use null for unlimited ceilings. Do not call network services from a host hook. The intake and claim hooks additionally receive the classification; recheck host suspension and marketing eligibility in worker processes too.

Copy `distribution/backend/dist/sendock-backend-0.4.0.tgz` into your application's `vendor/`. From that project's root, choose **one** package manager:

```sh
npm install --save-exact ./vendor/sendock-backend-0.4.0.tgz express@5.3.0 pg@8.23.1
# or
bun add --exact ./vendor/sendock-backend-0.4.0.tgz express@5.3.0 pg@8.23.1
```

Keep the immutable archive at that relative path with your manifest and lockfile. Record the source revision and verify the archive checksum in CI. Use `npm ci` or `bun install --frozen-lockfile` with the same toolchain. Registry access or a populated cache is required for third-party dependencies. Repack after changes; use a new version and refresh the lock for each release rather than overwriting a pinned archive. Do not install individual private workspaces or the packaging directory.

The root exports core. Subpaths include `/contracts`, `/database`, `/express`, `/dashboard-api`, `/queue`, `/worker`, `/provider-smtp`, `/provider-ses` and `/provider-ses/feedback`. SES users should install the optional peers `@aws-sdk/client-sesv2@3.1200.0` and `@aws-sdk/client-sqs@3.1200.0`. The standalone runtime, account service and dashboard SPA are separate. Keep the package external to application bundlers so SQL assets stay beside the database module.

Run a separate migration task on your configured host pool before starting intake or workers:

```ts
import { migrateDatabase } from "@sendock/backend/database";
await migrateDatabase(pool);
```

Close a task-only pool afterwards. Follow [operations](operations.md) for upgrades and [administrator bootstrap](api-keys.md) for credentials. Use the same release for workers and API.

## Run the processes from source

From the repository root with Docker Compose v2 or newer, use this instead of starting the full stack, or stop the Compose API and worker first. Use only a disposable local database and Mailpit.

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
import { createSendock } from "@sendock/backend";
import { postgresDatabase } from "@sendock/backend/database";
import { expressAdapter } from "@sendock/backend/express";

const database = postgresDatabase(pool);
const sendock = createSendock({ database });
app.use("/api/sendock/v1", expressAdapter(sendock));
```

Mount before any global JSON parser to retain the adapter's size limit and error format. The router adds `/emails`, `/suppressions`, `/domains`, `/api-keys`, `/usage`, `/webhooks` and `/webhook-deliveries` and their resource routes, not another version prefix. Migrate the same database used by the worker. The HTTP process has no dependency on a live queue or SMTP connection.

By default each request looks up the bearer token's SHA-256 digest. To integrate another identity system, inject an async `auth(token)` returning `{ organizationId, permissions }` or `null`. This **replaces** key verification. Validate issuer, membership, permissions and revocation in the host; never trust a caller-supplied organization. The optional `logger.error(event)` and `metrics.increment(event, source)` hooks take bounded names only. For a host-owned Prometheus counter with labels `event` and `source`, pass `metrics: { increment: (event, source) => counter.inc({event, source}) }`. Count API acceptances, dispatch outcomes and unique provider events separately. A submission and subsequent Send notification are different observations, not two messages. This is operational telemetry, not a billable ledger or a complete count of database transitions.

## Dashboard and developer credentials

Keep the bearer API for developer keys. For the optional UI, see the [dashboard setup](dashboard.md) and [host integration example](https://github.com/dhem-org/sendock/blob/main/docs/embedding.md#dashboard-and-developer-credentials).

<!-- repo-only:start -->
To use the [Sendock dashboard](dashboard.md) with an existing product login, import the optional `@sendock/backend/dashboard-api` adapter. Mount it before global body parsers, after the host's session middleware. This example assumes a same-origin host and an existing `pool`. `readVerifiedSession` and `sendAccountMail` are **host implementations**, not Sendock dependencies.

```ts
import { dashboardAdapter, teams } from "@sendock/backend/dashboard-api";

const uiOrigin = "https://app.example.org";
const http = { database: postgresDatabase(pool) }; // share DNS, provider and deny-only policy options too
app.use("/api/sendock/v1", expressAdapter(createSendock(http)));
app.use(
  "/api/dashboard",
  dashboardAdapter({
    http,
    uiOrigin,
    teams: teams(pool, false), // explicit operator setup; no unrestricted organization creation
    provider: { kind: "smtp", mailpit: false },
    mail: sendAccountMail, // (to, subject, text) => Promise<void>; independent invitation transport
    async authenticate(req) {
      const user = await readVerifiedSession(req);
      if (!user?.active || !user.emailVerified) return null;
      return {
        issuer: "urn:example:accounts",
        subject: user.id,
        email: user.email,
        name: user.name,
        fresh: user.authenticatedAt > Date.now() - 600_000, // trusted login time in ms, not activity
      };
    },
  }),
);
app.get("/config.json", (_, res) =>
  res.set("Cache-Control", "no-store").json({
    apiBase: uiOrigin,
    auth: { mode: "host", login: uiOrigin + "/login", logout: uiOrigin + "/logout" },
  }),
);
```

Serve the built SPA with the [static hosting rules](dashboard.md#static-ui-and-source-development). Host login/logout URLs should return to the dashboard; protect sign-out against CSRF. Keep issuer namespaces stable, unique and distinct from `sendock:standalone`. Verify expiry, revocation, account status and email, never client-supplied identity headers. Host frontends on another origin require exact-origin credentialed CORS, including preflights, and same-site session cookies. The adapter requires `X-Sendock-Dashboard: 1` and checks the UI Origin on mutations. Keep host CSRF protections enabled. Host owns its resources, identity lifecycle, mail transport and safe error logging. Provision the [first owner](dashboard.md#self-hosting-and-upgrades) with the same operator CLI.

Internally `dashboardAuth` separates verified session proof from the active membership lookup. A host that calls core directly can still use `dashboardAuth(verifySessionBearer, resolveCurrentGrant)` as its `auth` option on a **separate** instance. The default Express adapter only extracts bearer tokens. `authorize` can only narrow the resulting [permissions](api-keys.md#permissions), including delegation. Never fall back to another method after failed authentication. Switching organizations, revoking a session and removing a member don't reassign or revoke existing developer credentials.

<!-- repo-only:end -->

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

Only the SES host needs the optional AWS peers. Use the same settings and database for API and worker. For a separate HTTP process use `createSendock({database, providerDomains: ses.domains})` with the management role; no queue or feedback reader is needed there. The following uses a host-owned queue and database and assumes [AWS setup](ses.md) is complete:

```ts
import { sesProvider } from "@sendock/backend/provider-ses";
import { startFeedback } from "@sendock/backend/provider-ses/feedback";
import { createWorker } from "@sendock/backend/worker";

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
import { createSendock } from "@sendock/backend";
import { postgresDatabase } from "@sendock/backend/database";
import { smtpProvider } from "@sendock/backend/provider-smtp";
import { bullQueue } from "@sendock/backend/queue";
import { createWorker } from "@sendock/backend/worker";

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

Use `noeviction` Redis. Prefer a dedicated Redis database per installation. When embedding on shared infrastructure, reserve a unique BullMQ prefix per PostgreSQL installation instead. Pass the same third argument to both factories, e.g. `bullQueue(redisUrl, logger, { prefix: "mail-prod" })` and `webhookQueue(redisUrl, logger, { prefix: "mail-prod" })`. Both publishers and consumers use it. Prefixes accept 1–64 ASCII letters, digits, underscores or hyphens. The default remains `bull`; queue names are unchanged. Never mix environments or change a live prefix without draining and fencing the old workers. Prefixes prevent collisions, not unauthorized access or eviction. Restrict Redis access and never flush a shared database.

## Inject sending controls

[Policy CLI and semantics](usage.md). Keep limits in PostgreSQL so every HTTP mount and worker sees the same settings. From an authenticated **operator process**, not a public request handler:

```ts
import { createSendock } from "@sendock/backend";
import { postgresDatabase } from "@sendock/backend/database";
import { Pool } from "pg";

const { DATABASE_URL, ORG_ID } = process.env;
if (!DATABASE_URL || !ORG_ID) throw new Error("Configure operator context");
const pool = new Pool({ connectionString: DATABASE_URL });
try {
  const database = postgresDatabase(pool, {
    sendingRule: ({ to }) => to.toLowerCase().endsWith("@example.test"),
  });
  const service = createSendock({ database });
  await service.configurePolicy(
    ORG_ID,
    {
      mode: "sandbox",
      allow: ["reader@example.test"],
      daily: 50,
      monthly: 500,
      requests: { requestsPerMinute: 120, burst: 10 },
    },
    "local-operator",
  );
} finally {
  await pool.end();
}
```

The optional `sendingRule({organizationId,from,to})` is an additional deny-only check, not persisted by `configurePolicy`. Inject the same rule when constructing the database adapter on **every** HTTP and dispatch host. It runs synchronously under transaction locks; use pure, local decisions only. Never perform I/O there. Omit it for the standard installation. A host can replace the built-in request buckets with `createSendock({database, requestLimiter: async grant => ...})` returning null for allow or positive seconds to retry. Apply a replacement consistently; it does not bypass durable recipient quotas.

### Transactional host checks

For checks that need current database state, the optional third argument to `postgresDatabase(pool, {}, hooks)` accepts `HostHooks` from `@sendock/backend/database`. All callbacks run inside the operation's transaction, under the organization lock. Use only the supplied `query` tagged template (returns a row array; interpolations bind values, not identifiers). Do not retain it, open another connection, call a service or wait on unrelated locks. Use the same organization lock before changing host policy. Standalone installations need no hooks or extra tables.

- `intake(query, organizationId, recipients)` runs after built-in checks and before inserting a new message. `recipients` excludes local suppressions and can be zero. Replays skip the callback. Throw `SendockError` to deny; any error rolls back intake and idempotency together. Use PostgreSQL `now()` for the same instant as the message's default intake timestamp.
- `domain(query, organizationId)` runs before registration. Throw to deny. Count active registrations with `deleted_at IS NULL`, not just verified domains.
- `claim(query, organizationId)` must return `true` to dispatch. A negative decision is terminal (`policy_ineligible`); throw on transient database faults to roll back the claim instead. Expired handoffs remain ambiguous. Do not charge a reservation twice or recheck a now-exhausted allowance here.

`teams(pool, allowCreate, hooks)` accepts optional `created(db, organizationId, userId)` after the initial owner is inserted, and `member(db, organizationId)` before accepting a non-owner invitation. Use `db.query(text, values)` within that transaction. Failure rolls back creation or leaves the invitation unconsumed. An operator's owner bootstrap is not a regular member addition. Existing and externally created organizations require independent provisioning.

`dashboardAdapter({ ...options, hostedBilling })` optionally mounts GET and POST `/organizations/:orgId/billing` for the current owner only. The handler receives `{ method, organizationId, user, fresh, body }` and returns a public JSON value. `user` is the verified dashboard user; `body` is untrusted and undefined for reads. Validate commands, use only server-side account mappings, and require fresh proof where appropriate. Do not return credentials or arbitrary provider responses. Enable the matching [dashboard](dashboard.md) extension only on that host.

For per-organization expiry, supply `organizationId` to `retentionBatch(pool, { organizationId, batch, apply, contentDays, historyDays, webhookDays })`. Omitting it retains installation-wide behavior. Preview with `apply: false` before deleting data. See [operations](operations.md#retention).

## Deliver customer webhooks

For HTTP only, pass `createSendock({ database, webhooks: { encryptionKey } })`. Reads, disable and delete work without a key. Use a separate queue and worker for [customer notifications](webhooks.md), even inside an existing worker process:

```ts
import { createSendock } from "@sendock/backend";
import { webhookQueue } from "@sendock/backend/queue";
import { createWebhookWorker } from "@sendock/backend/worker";

// database and encryptionKey are host-owned, as above
const publisher = webhookQueue("redis://127.0.0.1:56379");
const hooks = createSendock({
  database,
  webhooks: { encryptionKey, queue: publisher, timeoutMs: 5000, maxAttempts: 8 },
});
const consumer = createWebhookWorker(hooks, { concurrency: 5 });
async function closeWebhooks() {
  await consumer.close();
  await publisher.close();
  // Close shared pool only after all other consumers and API mounts drain.
}
```

No email provider or AWS reader is required by this consumer. Inject `logger.error`, `metrics.increment` and optionally `metrics.webhook(outcome)` for external telemetry. The latter reports succeeded/retry/failed after processing; it isn't the authoritative attempt history. See the tested [loopback fixtures](../tests/integration/webhooks.ts).
