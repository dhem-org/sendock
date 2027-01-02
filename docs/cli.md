# Local CLI

## Install the preview

**Not published.** Use a trusted local tarball with Node.js 24. Build it once with `bun install --frozen-lockfile` and `bun run tools:pack` in the checkout (Bun 1.4.5 and npm). Copy the archive from `apps/tools/dist/` to the target machine. The SDK is included.

```sh
npm install --global --ignore-scripts /absolute/path/sendock-cli-0.1.0.tgz
sendock --help
sendock config --json
```

If the executable isn't found, check npm’s global bin directory on PATH or install without `--global` and use `./node_modules/.bin/sendock`. Help, config and webhook verification work offline. Sending, status and marketing commands require a reachable API and an authorized key. Reinstall a fresh archive to update or run `npm uninstall --global @sendock/cli` to remove a global install.

**After official publication only:** use `npx @sendock/cli --help` or `bunx -p @sendock/cli sendock --help`. These may fetch packages.

## Run from source

From a checkout with Node.js 24 and Bun 1.4.5, run `bun install --frozen-lockfile`, then `bun run sendock --help`. This builds just the tools and the [Node SDK](sdk-node.md). No global package, credential store or daemon. For scripts, build once with `bunx tsc -b apps/tools` and invoke Node directly:

```sh
sendock() { node apps/tools/dist/cli.js "$@"; }
# Fresh local shell only; reuse the existing dev key on restarts.
export SENDOCK_DEV_KEY="$(openssl rand -hex 32)"
docker compose up --build --wait
sendock doctor
sendock config
id=$(sendock send --idempotency-key local-1 --json | jq -er .id)
sendock status "$id" --json
```

Use the [Compose quickstart](../README.md) with no remote overrides. Doctor checks the local API health port (3000), Mailpit readiness (8025) and development key presence, not authorization or the worker. It respects API_HOST_PORT and MAILPIT_HOST_PORT. Check Mailpit at http://127.0.0.1:8025. Stop with `docker compose down`.

- `config` shows the endpoint and key presence only. SENDOCK_BASE_URL defaults to http://127.0.0.1:3000/v1; for embedding use http://127.0.0.1:3001/api/sendock/v1. Use only trusted endpoints. HTTPS required off loopback. SENDOCK_API_KEY takes precedence; SENDOCK_DEV_KEY is only used on loopback. Inject keys through the environment, never flags or source files.
- `send` calls the configured API **for real** (emails:send). Defaults: hello@sendock.test to reader@example.test. Override with `--from`, `--to`, `--subject`, `--text` using synthetic data only; arguments can be visible in shell history and process listings. Reuse an idempotency key only for the same logical send. Without one the SDK won't retry sends.
- `status ID` (emails:read) shows recipient IDs, attempts and reasons, not addresses. Acceptance is not delivery. Mailpit usually ends at submitted. For unknown outcomes, [investigate before resending](delivery.md).
- `--json` prints one JSON result on stdout. Failures exit nonzero with `{"error":{"code":"…"}}` on stderr; HTTP errors can include status and retryAfter seconds. A negative doctor report stays on stdout with exit 1. Status reports are snapshots; inspect the status field, not just the exit code.

## Contacts and marketing

Pipe one JSON object (up to 256 KiB) into `marketing query` (contacts:read) or `marketing change` (contacts:write, except `settings` which requires marketing:manage). Changes **write to the configured organization**. Use synthetic data locally. For real data use protected stdin, not shell arguments or history. Default output is a summary; `--json` returns the full response, which may contain contact data, consent evidence or private confirmation links. Never log it.

```sh
printf '%s\n' '{"action":"upsert","contacts":[{"email":"reader@example.test","tags":["beta"],"properties":{"visits":3,"trial":true}}]}' | sendock marketing change
printf '%s\n' '{"action":"list","limit":20,"filter":{"join":"and","groups":[{"join":"or","conditions":[{"field":"tag","value":"beta"}]}]}}' | sendock marketing query --json
printf '%s\n' '{"action":"overview"}' | sendock marketing query --json
```

Repeat `list` with the returned `cursor` and unchanged filters and sort until the cursor is null. Use `detail` with the contact `id` for history and preferences. `overview` includes audiences, segments, topics and settings. See `MarketingQuery` and `MarketingChange` in [OpenAPI](openapi.json) for all actions, including audience membership, segment filters, consent and deletion. An import (up to 200 contacts) never grants or restores consent. Only use `consent` with real source and evidence; never infer permission from a tag, audience or segment.

`send` defaults to transactional. For an eligible, explicitly subscribed recipient use `send --classification marketing` (marketing:send), optionally with `--topic-id UUID`. Never retry a blocked marketing send as transactional. This is a single message, not a campaign.

## Webhooks

Offline: pipe a fresh capture as a JSON object with `body` (exact raw UTF-8 string including whitespace) and `headers` (webhook-id, webhook-timestamp and webhook-signature) into `sendock webhook verify --json`. Supply the endpoint secret via SENDOCK_WEBHOOK_SECRET, not the installation encryption key. Maximum envelope 1 MiB. Verification checks signature, timestamp (five minutes) and event identity; deduplicate IDs separately. Never log captures.

With webhooks configured and webhooks:manage permission, `sendock webhook test ENDPOINT_ID` queues a real webhook.test; inspect the returned ID with `sendock webhook status DELIVERY_ID`. Use only a controlled destination. Default Compose does not enable webhooks. See the [local-only fixture](webhooks.md#local-only-fixture); no tunnel or destination bypass is added.
