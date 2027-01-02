# Sendock — agent guide

Sendock is one transactional email API for standalone Node.js and embedded Express 5. Work on a feature branch. Keep `.ignore/` local and sibling repositories read-only. No Dhem account or private dependency is required.

## Commands (repository root)

- Bun 1.4.5 workspaces; Node.js 24 runtime. Install with `bun install --frozen-lockfile`. After dependency changes run `bun install` and review manifests, references and `bun.lock`.
- ESM exports resolve to built `dist/` files. `bun run build` builds TS references and Vite; `bun run typecheck` includes tests and the SPA. Run `bun run lint`, `bun run format:check` and `bun run test` (Vitest, **not** Bun's native runner). Format with `bun run format`.
- Run `bun run test:integration` for sending, auth or persistence changes. Requires Docker Compose v2 or newer. Tests own a disposable project on random loopback ports, exercise both hosts, create a temporary upgrade database, stop workers and flush **only the test Redis** before teardown. Use only Mailpit, loopback, mocked AWS clients and controlled DNS. No live AWS or external mail. Keep BuildKit optional.
- Local: `export SENDOCK_DEV_KEY="$(openssl rand -hex 32)"`, then `docker compose up --build --wait`. Setup migrates and seeds; `docker compose down` preserves PostgreSQL. For source processes follow [embedding](docs/embedding.md): `bun run migrate`, `NODE_ENV=development bun run seed:dev`, `bun run dev`. Don't overlap Compose ports. `bun run embedded` needs only `DATABASE_URL` and an existing worker for delivery.
- Production: use `compose.production.yaml` separately, never the dev seed. Follow [operations](docs/operations.md) for readiness, restore and upgrades. `bun run retention` previews one batch; only `--apply` expires data. Preserve live outboxes, ledger FKs, feedback deduplication and idempotency. No automatic expiry on import or startup.
- Operator controls: `bun run policy "$ORG_ID" operator-id /private/policy.json` replaces policy; use `suspend` or `restore` instead of the file for incidents. Requires `DATABASE_URL`. Never mount `configurePolicy` or trust customer-supplied policy/actor IDs. See [usage](docs/usage.md).
- First admin: [operator bootstrap](docs/api-keys.md), not the development seed. Never print the output file, put it in the repo or add a public provisioning route.

## Locations:
- Server: ~/Desktop/Projects/dhem/servers/first-server
- Micro-services: /home/developer/Desktop/Projects/dhem/servers/micro-services/sendock-worker 

## Boundaries

- `packages/contracts`: Zod requests/responses. Run `bun run openapi` and review `docs/openapi.json` and `docs/dashboard.openapi.json` after changes; CI checks drift. Keep MIT SDKs independent of AGPL code.
- `sdk/node` and `sdk/python`: public wire contract only. Regenerate both clients with `python sdk/generate.py` (Ruff 0.17.8 and workspace Biome). See [SDK checks](sdk/README.md); keep signature fixtures shared. Never publish during verification.
- `packages/core`: strict Node-compatible TypeScript. `createSendock({ database })` serves HTTP operations; add both `queue` and `provider` for dispatch. No environment reads, migrations, connections or startup on library import. Hosts own injected resources.
- `packages/express`: mount before global body parsers at the versioned prefix. Keep validation and authorization in core; map only safe errors here. `examples/embedded` is a real host, not a second implementation.
- `packages/database`: caller-owned pg Pool. Keep Drizzle mappings, reviewed SQL in `migrations/` and journal aligned. Append migrations; never push a schema or edit an applied migration. Only use the `sendock` schema.
- `packages/queue` owns BullMQ connections. Use noeviction Redis with a dedicated database or, for embedding, an exclusive BullMQ prefix per installation. Keep publisher and consumer prefixes aligned. Only recipient IDs enter `sendock-dispatch`, only delivery IDs enter `sendock-webhooks`. `packages/worker` runs independent `createWorker` and `createWebhookWorker` relays/consumers. `apps/runtime` owns standalone config and CLI tasks. Close workers and feedback pollers before publishers, clients and pools.
- SMTP/Mailpit is default. `packages/provider-ses` is optional, dynamically loaded by runtime. Implement `Provider.send` per recipient; keep control-plane calls in `ProviderDomains.inspect`, not dispatch. Align provider policies across API and worker. Provision only with fresh proof and explicit authority; never overwrite existing identities. See [SES setup](docs/ses.md).
- `apps/tools`: [CLI](docs/cli.md) uses the Node SDK and environment credentials only. Keep [MCP](docs/agents.md) read-only and offline: stdio, public guide snapshots and developer OpenAPI only. Run `bun run tools:pack` for local archives, `bun run docs:build` then `bun run tools:check` for isolated install and freshness tests. Keep release gates in place. Ship MIT notices and separate CC BY 4.0 terms for MCP snapshots. Update `skills/sendock/SKILL.md` with tool changes.

## Licensing and distribution

- Follow [component licenses](docs/licensing.md) and [contribution review](CONTRIBUTING.md). Keep proprietary Cloud code and commercial permissions outside the repository. Do not publish or remove private flags without approval.
- `distribution/backend` stages one AGPL-3.0-only ESM archive, not another workspace. Run `bun run backend:pack` or `bun run backend:check` (isolated npm/Node and Bun installs). Maintain the module allowlist, exports, declarations, optional peers and migration assets together. Reserve `sendock` for the MIT client.

## Public documentation

- `apps/docs`: Astro + Starlight. Run `bun run docs:dev` or `bun run docs:build` (includes link and output checks). [Authoring](apps/docs/README.md). Edit canonical guides in `docs/`, not generated pages. Only `docs/openapi.json` feeds the reference. Keep the explorer offline and credential-free.

## [Dashboard](docs/dashboard.md)

- `apps/dashboard`: Vite + React SPA. `bun run dashboard:dev` proxies `/config.json` to port 3000; set API's `SENDOCK_UI_ORIGIN=http://127.0.0.1:5173`. Express or static hosting serves the same build. Only public settings at runtime. No SSR.
- `bun run test:browser` needs Compose and Chromium (`bunx playwright install chromium` or `CHROMIUM_PATH`). It builds first; don't overlap Vite builds. Check both serving modes and themes at 1280/820/390/320px. Stack tables by available page width, not viewport width.
- Use TanStack Router/Query/Table, Tailwind + shadcn/ui, React Hook Form + Zod, Lucide and Sonner. Use Recharts only for real data. Scope query caches by identity and organization. Extend `src/ui.tsx`, `components/ui` and semantic tokens in `src/style.css`. Follow the [Page, Panel and responsive table conventions](docs/dashboard.md#dashboard-design-conventions).
- `SENDOCK_DASHBOARD` defaults off. `packages/dashboard-auth` mounts Better Auth before parsers for standalone. Logto for Cloud, host proof for embedding. No provider dependencies in core. Keep account SMTP independent; Mailpit locally. Operator `bun run owner <private-file> <email> [org-id]` is separate from developer key bootstrap.
- Use `@logto/react` for resource access tokens. Verify via cached JWKS, issuer, audience (support `https://api.dhem.io`), expiry, subject and required application scopes on the server. Scopes admit the app, not an organization.
- `packages/dashboard-api` verifies identity and resolves membership via `dashboardAuth`. Sendock owns organizations, memberships, invitations, roles and grants; don't enable provider organization systems. Check membership on each scoped request. Switching never reassigns developer keys. Installation operators aren't organization owners by default.

- Optional hosts can inject admission, team, dispatch and retention controls and advertise `hostedBilling`. Keep these hooks generic, transaction-local and off by default. No commercial terms, checkout SDK, credentials or vendor dependency in this project. Test standalone absence and untrusted roles. See [embedding](docs/embedding.md) and [dashboard](docs/dashboard.md).

## Invariants

- Derive organization and permissions on every request, never from message fields. `auth` replaces digest lookup; `dashboardAuth` separates session proof from membership. `authorize` only narrows grants. Enforce delegation ceilings on creation **and rotation**. Bind restricted keys to registration IDs, not mutable DNS names.
- Store only key digests and safe identifying prefixes. No credentials, addresses, message content or raw adapter errors in logs, queue errors or metrics. Never serialize storage rows as API keys.
- Pending names are not exclusive. Enforce verified ownership via the partial unique index. Resolve DNS outside transactions; compare revisions on update. Ownership, administrative state and provider readiness are separate. Keep `providerDns` consistent across hosts. See [domains](docs/domains.md).
- [Marketing](docs/marketing.md): profiles and list membership never imply consent. Preserve opt-out digests across deletion. Lock the organization before changes; check contact and settings generations at claim. Keep transactional and marketing queues separate; project marketing facts from the shared ledger, never meter jobs. No customer data or capability URLs in logs. Keep site catalog, examples, SDKs and [worker setup](docs/marketing-runtime.md) aligned.
- Commit org-scoped idempotency, email, recipients, initial events and outbox together. PostgreSQL owns due times, attempts and recovery. Check domain eligibility and org/address suppressions on acceptance **and** claim. Lock canonical addresses even when no block exists. Suppressed recipients have no job. Generation changes invalidate queued work across restoration. Preserve history and replay IDs.
- `events` AFTER INSERT triggers meter recipient facts and enqueue customer webhooks atomically. Never increment billing from telemetry or Redis. Keep ledger facts unique per recipient/category; settle on original UTC intake day. Quota = accepted − suppressed − failed; unknown consumes capacity but is not billable. Keep daily projections reconcilable.
- Serialize new intake, policy edits and opted-in reputation evaluation on organization before address/counter locks. Recheck suspension generation, sandbox and synchronous host rule at claim. Never put network calls inside these locks. Request buckets are independent; a denied key must not spend shared capacity.
- [Webhooks](docs/webhooks.md): same base64 32-byte `SENDOCK_WEBHOOK_KEY` on API/worker. Never expose ciphertext or log destinations. Preserve raw payload and stable event UUID on replay; fence completions by attempt. Resolve and pin public HTTPS addresses on every attempt, no redirects. Only explicitly injected exact loopback fixtures in tests; no external webhook traffic.
- Lock outbox before recipient. Commit attempt UUID **before** provider I/O outside the transaction. SES SDK maxAttempts must be 1. Retry only known non-acceptance. Expired or ambiguous handoffs remain `unknown` until evidence arrives. Submission ≠ recipient-server acceptance ≠ inbox.
- `ingest` is trusted internal input only. Require dedicated SNS → SQS with restrictive AWS source policies, not just matching JSON. Match committed attempt, destination and provider ID; derive org from storage. Deduplicate, append history and apply blocks in one transaction before acknowledgement. Provider delays never enqueue retries. Update [delivery](docs/delivery.md), executable examples and [agent index](docs/llms.txt) with behavior changes.

## Execution efficiency

- Read only files relevant to the current task.
- Do not repeatedly inspect the entire repository or roadmap.
- Do not research established decisions unless necessary.
- Prefer targeted tests during development.
- Run full relevant regression checks once before completion.
- Limit browser screenshots to meaningful verification.
- Avoid unnecessary subagents and repeated code reviews.
- Implement directly unless a material decision requires approval.
- Keep progress updates brief and final reports under 150 words.
- Maintain .ignore/sendock.md as concise milestone checkpoints.

Follow existing architecture. Read only relevant files.
Work on a feature branch. Implement directly without lengthy planning.
Reuse existing code. No unrelated refactoring or speculative features.
Run relevant checks and targeted tests. Update affected documentation,
AGENTS.md when conventions change, and the local milestone tracker.
No commits, pushes or deployments. Keep reports consize/effective.
