# Sendock — agent guide

Sendock is one transactional email API for standalone Node.js and embedded Express 5. Work on a feature branch. Keep `.ignore/` local and sibling repositories read-only. No Dhem account or private dependency is required.

## Commands (repository root)

- Bun 1.4.5 workspaces; Node.js 24 runtime. Install with `bun install --frozen-lockfile`. After dependency changes run `bun install` and review manifests, references and `bun.lock`.
- ESM exports resolve to built `dist/` files. `bun run build` uses TypeScript project references; `bun run typecheck` also checks tests. Run `bun run lint`, `bun run format:check` and `bun run test` (Vitest, **not** Bun's native runner). Format with `bun run format`.
- Run `bun run test:integration` for sending, auth or persistence changes. Requires Docker Compose v2 or newer. Tests own a disposable project on random loopback ports, exercise both hosts, create a temporary upgrade database, stop workers and flush **only the test Redis** before teardown. Use only Mailpit, loopback, mocked AWS clients and controlled DNS. No live AWS or external mail. Keep BuildKit optional.
- Local: `export SENDOCK_DEV_KEY="$(openssl rand -hex 32)"`, then `docker compose up --build --wait`. Setup migrates and seeds; `docker compose down` preserves PostgreSQL. For source processes follow [embedding](docs/embedding.md): `bun run migrate`, `NODE_ENV=development bun run seed:dev`, `bun run dev`. Don't overlap Compose ports. `bun run embedded` needs only `DATABASE_URL` and an existing worker for delivery.
- First admin: [operator bootstrap](docs/api-keys.md), not the development seed. Never print the output file, put it in the repo or add a public provisioning route.

## Boundaries

- `packages/contracts`: Zod requests/responses. Run `bun run openapi` and review `docs/openapi.json` after changes; CI checks drift. Keep the future MIT SDK independent of AGPL runtime packages.
- `packages/core`: strict Node-compatible TypeScript. `createSendock({ database })` serves HTTP operations; add both `queue` and `provider` for dispatch. No environment reads, migrations, connections or startup on library import. Hosts own injected resources.
- `packages/express`: mount before global body parsers at the versioned prefix. Keep validation and authorization in core; map only safe errors here. `examples/embedded` is a real host, not a second implementation.
- `packages/database`: caller-owned pg Pool. Keep Drizzle mappings, reviewed SQL in `migrations/` and journal aligned. Append migrations; never push a schema or edit an applied migration. Only use the `sendock` schema.
- `packages/queue` owns BullMQ connections. Use dedicated noeviction Redis per installation. Only recipient IDs enter `sendock-dispatch`; never mix webhook work into it. `packages/worker` runs relay and consumer. `apps/runtime` owns standalone config and CLI tasks. Close workers and feedback pollers before publishers, clients and pools.
- SMTP/Mailpit is default. `packages/provider-ses` is optional, dynamically loaded by runtime. Implement `Provider.send` per recipient; keep control-plane calls in `ProviderDomains.inspect`, not dispatch. Align provider policies across API and worker. Provision only with fresh proof and explicit authority; never overwrite existing identities. See [SES setup](docs/ses.md).

## Invariants

- Derive organization and permissions on every request, never from message fields. `auth` replaces digest lookup; `dashboardAuth` separates session proof from membership. `authorize` only narrows grants. Enforce delegation ceilings on creation **and rotation**. Bind restricted keys to registration IDs, not mutable DNS names.
- Store only key digests and safe identifying prefixes. No credentials, addresses, message content or raw adapter errors in logs, queue errors or metrics. Never serialize storage rows as API keys.
- Pending names are not exclusive. Enforce verified ownership via the partial unique index. Resolve DNS outside transactions; compare revisions on update. Ownership, administrative state and provider readiness are separate. Keep `providerDns` consistent across hosts. See [domains](docs/domains.md).
- Commit org-scoped idempotency, email, recipients, initial events and outbox together. PostgreSQL owns due times, attempts and recovery. Check domain eligibility and org/address suppressions on acceptance **and** claim. Lock canonical addresses even when no block exists. Suppressed recipients have no job. Generation changes invalidate queued work across restoration. Preserve history and replay IDs.
- Lock outbox before recipient. Commit attempt UUID **before** provider I/O outside the transaction. SES SDK maxAttempts must be 1. Retry only known non-acceptance. Expired or ambiguous handoffs remain `unknown` until evidence arrives. Submission ≠ recipient-server acceptance ≠ inbox.
- `ingest` is trusted internal input only. Require dedicated SNS → SQS with restrictive AWS source policies, not just matching JSON. Match committed attempt, destination and provider ID; derive org from storage. Deduplicate, append history and apply blocks in one transaction before acknowledgement. Provider delays never enqueue retries. Update [delivery](docs/delivery.md), executable examples and [agent index](docs/llms.txt) with behavior changes.
