# Sendock — Agent Instructions

## Working in this repository

- Run `bun install --frozen-lockfile` at the root to verify workspace resolution. After editing dependencies, run `bun install` and review `bun.lock` together with the manifests.
- This is a workspace scaffold. Add development and test commands here as they become available.
- Work on a feature branch, not directly on `main`. Keep `.ignore/` local. Treat `../dhesend/`, if present, as reference only: port individual pieces with tests, never its history, secrets or deployment configuration.

## Implementation boundaries

- Keep `packages/core` strict TypeScript and Node-compatible. Inject adapters into `createSendock`. Imports must not read the environment, open connections, run migrations or start processes. The host owns resources it injects.
- Keep Express in `packages/express`. Put reusable worker logic in `packages/worker`, not `apps/worker`. The standalone server and worker configure dependencies and handle shutdown.
- Define Zod schemas in `packages/contracts`. Derive OpenAPI 3.1 and SDK types from those contracts rather than maintaining separate API definitions. Keep the MIT SDK independent of AGPL runtime code.
- Use explicit migrations in the PostgreSQL `sendock` schema. Keep dispatch and webhook queues separate. Standalone and embedded sending must work without Dhem accounts or private services.

## Checks for sending changes

- Exercise the same core through standalone Docker Compose and an embedded Express fixture. Use Mailpit for local delivery.
- Test organization isolation, key revocation, idempotency and per-recipient outcomes. Persist acceptance and outbox work atomically. Reconcile ambiguous provider handoffs before retrying.
- Keep message bodies, recipient addresses and credentials out of logs and metric labels.
