# Sendock — agent guide

Sendock is a transactional email API for standalone Node.js and embedded Express 5. Both modes use the same core, PostgreSQL outbox and worker. No Dhem account or private service is required. Work on a feature branch. Keep `.ignore/` local; treat sibling repositories as read-only references.

## Commands (repository root)

Use Bun 1.4.5 for workspaces and Node.js 24 for runtime. The ESM exports point at built `dist/` files, not TypeScript source.

- Install: `bun install --frozen-lockfile`. After dependency changes run `bun install` and review manifests and `bun.lock`.
- Build: `bun run build` (TypeScript project references). `bun run typecheck` also checks tests. Keep package references and dependencies aligned.
- Check: `bun run lint`, `bun run format:check`, `bun run test` (Vitest unit tests). Format with `bun run format`. Use **bun run test**, not Bun's native test runner.
- End to end: `bun run test:integration` needs Docker Compose and Buildx. It creates a unique disposable project on random loopback ports, runs both hosts through Mailpit, stops workers and clears **only its own** Redis database, then removes its volumes.
- Standalone: `export SENDOCK_DEV_KEY="$(openssl rand -hex 32)"`, then `docker compose up --build --wait`. Keep the key in the same shell. Setup migrates and seeds; `docker compose down` preserves PostgreSQL.
- From source: follow [local setup](docs/embedding.md) for `DATABASE_URL`, `REDIS_URL`, `SMTP_HOST`, `SMTP_PORT`. Run `bun run migrate`, `bun run seed:dev`, then `bun run dev` for the API and worker watchers. Don't run them over the same Compose ports. `bun run embedded` needs only `DATABASE_URL` and an existing worker for delivery.

## Boundaries

- `packages/contracts` owns Zod request/response schemas. Run `bun run openapi` and review `docs/openapi.json` after changes. CI checks drift. Keep the future MIT SDK independent of AGPL runtime packages.
- `packages/core` is strict, framework-independent, Node-compatible TypeScript. `createSendock({ database })` accepts and reads; add both `queue` and `provider` for dispatch. Optional auth replaces key lookup. No environment reads, resource creation, migrations or startup on library import.
- `packages/express` owns the router and HTTP error mapping. Mount at the versioned prefix before a global body parser. `examples/embedded` is a real host, not an alternate implementation.
- `packages/database` adapts a caller-owned pg Pool. Keep Drizzle mappings, reviewed SQL in `migrations/` and its journal aligned. Append migrations; never push a schema or edit an applied migration. Use only the `sendock` schema.
- `packages/queue` owns BullMQ connections. Use dedicated Redis with noeviction for each installation. Only recipient IDs enter `sendock-dispatch`; never mix webhook work into it.
- `packages/worker` runs the relay and consumer. `packages/provider-smtp` handles one recipient per call. `apps/runtime` validates standalone config; `apps/server` and `apps/worker` manage process lifecycles. Close the worker before the publisher and pool. Injected resources belong to the host.

## Sending invariants

- Resolve organization and permissions from authenticated credentials on every request. Store only digests of random high-entropy keys. Enforce revocation, exact verified sender domains and tenant-scoped reads and idempotency. Never accept a tenant ID from the message.
- Commit idempotency, email, recipients, initial events and outbox together. An enqueue is not an acknowledgement. PostgreSQL owns due times, attempts and recovery; duplicate BullMQ jobs must be harmless.
- Lock the outbox row and commit handoff intent **before** SMTP. Never hold a transaction across network delivery. Retry only known non-acceptance. Lost replies and expired handoffs become `unknown`; reconcile before any resend. SMTP acceptance is `submitted`, never proof of inbox delivery.
- No credentials, addresses, message content or raw adapter exceptions in logs, queue errors or metric labels. Use only Mailpit or loopback fixtures and reserved test domains.
- For sending changes run both test suites. Cover tenant isolation, revocation, conflicting/concurrent keys, atomic rollback, recovery and mixed outcomes. Update executable examples, [delivery semantics](docs/delivery.md) and [agent index](docs/llms.txt) when behavior changes.
