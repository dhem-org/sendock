# Sendock

Run a transactional email API on its own or mount it inside Express 5. Both use the same Node.js core, PostgreSQL outbox, BullMQ worker and choice of SMTP or [Amazon SES v2](docs/ses.md). No Dhem account or external delivery service is needed.

**Development preview.** The local stack captures mail in Mailpit. Sendock can verify DNS ownership and manage scoped credentials. SES adds Easy DKIM setup, asynchronous delivery history and automatic bounce/complaint suppressions. [Customer webhooks](docs/webhooks.md) deliver signed lifecycle events independently of the mail queue. [Usage and sending controls](docs/usage.md) meter recipients in PostgreSQL, with optional quotas, throttling, sandbox allowlists and reputation thresholds. Neither provider proves inbox placement. Don't expose this stack publicly or use real recipient data. Use [local backend archives](docs/embedding.md) for native integration; packages are not published.

## Choose your starting point

- **Permission-based marketing:** [Manage contacts, consent, audiences and segments](docs/marketing.md). Marketing dispatch is opt-in and uses a separate queue.
- **Dashboard:** [Set up your first owner and send through Mailpit](docs/dashboard.md#first-send-locally). No AWS, public DNS or Dhem account. The optional dashboard supports verified accounts, recovery, invitations, multiple organizations, domain checks, scoped sending keys and real test-email status.
- **Developer tools:** [Local CLI](docs/cli.md), [read-only docs MCP](docs/agents.md), [agent skill](docs/skills.md) and [machine-readable docs](docs/machine-readable.md).
- **Self-hosting:** [Production Compose, backup and restore, monitoring, upgrades and retention](docs/operations.md). Use the separate production file, not the development quickstart.
- **Headless:** use the Docker Compose quickstart below. Authentication routes and dashboard assets are off by default.
- **Embedded:** [mount the existing API](#embed-the-same-api) and optionally [use your host's login](docs/embedding.md#dashboard-and-developer-credentials). Serve the same Vite build from Express or an independent static host.

## Send a message with Docker Compose

From the repository root with Docker Compose v2 or newer, OpenSSL and curl:

```sh
export SENDOCK_DEV_KEY="$(openssl rand -hex 32)"
docker compose up --build --wait
```

Compose runs the explicit migration and development seed before starting the API and worker. Keep the key in this shell. The fixture permits senders at exactly `sendock.test`.

```sh
send_example() {
  curl -fsS "$1/emails" \
    -H "Authorization: Bearer $SENDOCK_DEV_KEY" \
    -H "Idempotency-Key: $2" \
    -H 'Content-Type: application/json' \
    -d '{"from":"hello@sendock.test","to":"reader@example.test","subject":"First receipt","text":"Captured locally."}'
}
send_example http://127.0.0.1:3000/v1 standalone-1
```

HTTP `202` returns `{"id":"…"}` after PostgreSQL commits. Open [Mailpit](http://127.0.0.1:8025) or read the status with the returned ID:

```sh
printf 'Email ID: '
read -r id
curl -fsS -H "Authorization: Bearer $SENDOCK_DEV_KEY" "http://127.0.0.1:3000/v1/emails/$id"
curl -fsS -H "Authorization: Bearer $SENDOCK_DEV_KEY" "http://127.0.0.1:3000/v1/emails/$id/events?limit=20"
```

Repeat the same request and key to get the original ID without sending again. Use a new key for a new message. `submitted` means provider acceptance. SMTP stops there; SES `delivered` means the recipient server accepted the message, not that it reached an inbox. Inspect each recipient’s `reason`, `attempts` and history. [Suppressions](docs/delivery.md#suppressions) block individual recipients without blocking the rest of a request.

## Manage domains and credentials

For a standalone installation, [bootstrap the first administrator](docs/api-keys.md) from a trusted shell after migrating PostgreSQL. This CLI issues a developer credential, not a [dashboard owner account](docs/dashboard.md#self-hosting-and-upgrades). The development key above is limited to sending and reading.

1. [Register your exact sender domain](docs/domains.md), publish the returned TXT challenge and verify it. No SPF or DMARC changes are needed for proof of ownership.
2. [Issue a sending-only API key](docs/api-keys.md#use-the-api) bound to that registration. Save its token at creation.
3. Use the same email API. A disabled, suspended or deleted domain blocks new sends and invalidates queued work, but history remains available.

Upgrading an existing installation? Follow the [upgrade runbook](docs/operations.md#upgrades-and-rollback) and [first-admin instructions](docs/api-keys.md#first-administrator). Existing keys aren't promoted.

## Observe and control sending

Use a key with `usage:read` for `GET /v1/usage?days=7` and `GET /v1/usage/summary`. No default commercial quotas, accounts or billing services. [Configure an organization](docs/usage.md) from a trusted operator shell; changing limits is never a customer-facing HTTP operation.

To enable [webhooks](docs/webhooks.md), persist a separate 32-byte base64 `SENDOCK_WEBHOOK_KEY` on the API and worker. Register HTTPS receivers with `webhooks:manage`, verify the raw body and deduplicate event IDs. The [TypeScript receiver](examples/embedded/src/receiver.ts) and loopback integration fixture need no third-party webhook service.

## Embed the same API

Leave Compose running. In a second terminal, use Node.js 24 and Bun 1.4.5:

```sh
bun install --frozen-lockfile
export DATABASE_URL=postgres://sendock:local-only@127.0.0.1:55432/sendock_dev
bun run embedded
```

In the original shell:

```sh
send_example http://127.0.0.1:3001/api/sendock/v1 embedded-1
```

The [Express example](examples/embedded/src/index.ts) owns its pool. It needs neither Redis nor SMTP credentials: the existing worker picks up its committed outbox rows.

```ts
const sendock = createSendock({ database: postgresDatabase(pool) });
app.use("/api/sendock/v1", expressAdapter(sendock));
```

Stop the example with Ctrl-C and the stack with `docker compose down`. The PostgreSQL volume persists, including keys and idempotency records. Seeding a new key adds access; it does not revoke prior keys. Mailpit is ephemeral.

## Development and reference

Run `bun run docs:dev` for the [public documentation site](apps/docs/README.md) at `/docs/`. `bun run docs:build` checks the static build, examples and internal links.

- [Local development and embedding](docs/embedding.md) — run from source, configure adapters and shut down safely.
- [API and delivery behavior](docs/delivery.md) — validation, tenant boundaries, retries and reconciliation.
- [SES installation](docs/ses.md) — optional AWS roles, DNS and private feedback via SNS → SQS. The default stack needs no AWS account.
- [Generated OpenAPI 3.1](docs/openapi.json) · [Agent index](docs/llms.txt) · [Contributor instructions](AGENTS.md)
- [Dashboard configuration and upgrades](docs/dashboard.md) · [Private UI contract](docs/dashboard.openapi.json) · `bun run test:browser` exercises both hosting modes with Playwright.
- `bun run test` runs unit tests; `bun run test:integration` builds an isolated Compose stack and exercises both HTTP hosts through Mailpit.

Official MIT SDKs (not yet published): [TypeScript for Node.js and Bun](docs/sdk-node.md) and [Python sync and async](docs/sdk-python.md).

## Licensing

Platform, server, dashboard and native `@sendock/backend`: [AGPL-3.0-only](LICENSE). Commercial hosting is allowed. For proprietary embedding, see the [licensing FAQ and separate commercial permission](docs/licensing.md). The `sendock` npm name remains the MIT client, not the backend.

SDKs, CLI, MCP code and the agent skill are MIT. Documentation, including MCP guide and API snapshots, is [CC BY 4.0](docs/LICENSE). See [contribution terms](CONTRIBUTING.md).
