# Customer webhooks

Outbound notifications for one organization. **Not** an inbound provider API: [SES feedback](ses.md) stays on the private SNS → SQS path. A webhook response never changes email state or usage.

## Enable and register

After [migration and grants](api-keys.md), set the same `SENDOCK_WEBHOOK_KEY` on the API and worker. Generate it once, for example `export SENDOCK_WEBHOOK_KEY="$(openssl rand -base64 32)"` before starting Compose. Keep it in a secret manager and back it up separately. Never commit it, log rendered Compose configuration, or generate a new key at restart. This 32-byte installation encryption key is **not** a signing secret. Without it email still works, but registration, rotation, enabling, URL changes, test and replay return 503 and there is no standalone webhook consumer. Existing subscriptions keep accumulating work.

Use the [admin helper](api-keys.md#use-the-api), `jq`, `umask 077` and a receiving URL you control. The [organization policy](usage.md) limits active subscriptions to 32 by default (409 on creation or activation above the limit). Only grant `webhooks:manage` to trusted administrators: it permits subscribing to **all** organization email lifecycle metadata. Don't put passwords or access tokens in URLs. Endpoints must resolve to public HTTPS addresses; use the local fixture below for development instead of public test sites.

```sh
: "${HOOK_URL:?Set your HTTPS receiver URL}"
admin -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg url "$HOOK_URL" '{url:$url,events:["email.delivered","email.bounced","email.complained","email.failed"]}')" \
  "$BASE/webhooks" > "$private/hook.json"
hook=$(jq -er .id "$private/hook.json")
admin "$BASE/webhooks"
admin "$BASE/webhooks/$hook"
```

Transfer `secret` from the private response file directly to the receiver's secret store before testing. Only creation (201) and rotation (200) return it. Sendock generates 32 random bytes per endpoint and stores authenticated AES-256-GCM ciphertext bound to organization and endpoint. Losing the installation key requires restoring it or replacing endpoint credentials. Don't swap installation keys during a rolling deployment.

```sh
job=$(admin -X POST "$BASE/webhooks/$hook/test" | jq -er .id)
admin "$BASE/webhooks/$hook/deliveries?limit=20"
admin "$BASE/webhook-deliveries/$job"
admin "$BASE/webhook-deliveries/$job/attempts"
# After fixing a terminal failure, reschedule the same event, not the email:
if [ "$(admin "$BASE/webhook-deliveries/$job" | jq -r .status)" = failed ]; then
  admin -X POST "$BASE/webhook-deliveries/$job/replay"
fi
```

Test and replay return 202, not a synchronous delivery result. Test always emits `webhook.test` with `data: null`, regardless of subscriptions. List operations use `limit` 1–100 and `after=nextCursor` in ascending UUID order, not time order. Sort attempts by `attempt` when debugging. No response bodies, request headers or raw network errors are retained. A null `finishedAt` means the attempt is outstanding.

```sh
admin -X POST "$BASE/webhooks/$hook/rotate" > "$private/rotated.json"
# Update the receiver now. For five minutes new attempts carry both signatures.
admin -X PATCH -H 'Content-Type: application/json' \
  -d '{"events":["email.accepted","email.submitted","email.suppressed"]}' "$BASE/webhooks/$hook"
admin -X PATCH -H 'Content-Type: application/json' -d '{"enabled":false}' "$BASE/webhooks/$hook"
# To retire permanently instead of enabling again:
admin -X DELETE "$BASE/webhooks/$hook"
```

Only the immediately preceding key participates in overlap. [Webhook retention](operations.md#retention) can remove its stored ciphertext after overlap ends. For a compromised secret, stop accepting it at the receiver immediately. Rotation is independent of subscriptions. `events` replaces the subscription list for future events. Disabling or changing `url` invalidates old work even after re-enabling. Delete clears credentials and URL, retaining scoped delivery history. Invalidated work becomes `cancelled` at claim. Already claimed requests cannot be recalled.

## Verify before parsing

Sendock uses [Standard Webhooks v1](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md), not the vendor-specific header names used by [Resend](https://resend.com/docs/webhooks/verify-webhooks-requests) or [Stripe](https://docs.stripe.com/webhooks). Follow their raw-body, duplicate handling and quick acknowledgement guidance.

1. Capture the exact POST body **before** JSON middleware. Reject a `webhook-timestamp` more than 300 seconds in either direction; synchronize clocks. This Unix time in seconds belongs to the attempt, not the original event.
2. Remove `whsec_` and base64-decode the endpoint secret. HMAC-SHA256 the bytes `webhook-id + "." + webhook-timestamp + "." + rawBody`. Parse space-separated `v1,<base64>` entries in `webhook-signature`. Require a constant-time match against at least one supported signature. Never trust unsigned IDs or reserialize JSON to verify.
3. Validate the version and event, insert into a durable inbox unique by event ID, then return 2xx even for a duplicate. Process the inbox asynchronously and make downstream effects idempotent. Keep deduplication records as long as replay is possible.

[Executable TypeScript receiver](../examples/embedded/src/receiver.ts) implements verification and duplicate handling. In your own receiving application, create `CREATE TABLE inbox(id uuid PRIMARY KEY, event jsonb NOT NULL);` in the **application** database, then mount before `express.json()`:

```ts
import express from "express";
import { Pool } from "pg";
import { receiver } from "./examples/embedded/dist/receiver.js";

const { RECEIVER_DATABASE_URL, ENDPOINT_SECRET } = process.env;
if (!RECEIVER_DATABASE_URL || !ENDPOINT_SECRET) throw new Error("Configure receiver");
const app = express();
app.use(receiver(new Pool({ connectionString: RECEIVER_DATABASE_URL }), ENDPOINT_SECRET));
app.listen(9080, "127.0.0.1"); // POST /events
```

### Local-only fixture

`bun run test:integration` exercises this receiver using loopback, a temporary inbox, a real queue and no external requests. For your own isolated development mount, inject `webhooks: { encryptionKey, localOrigin: "http://127.0.0.1:9080" }` on the API and the same options plus `queue` on the worker ([embedding](embedding.md)). Register exactly `http://127.0.0.1:9080/events`. Both processes must share the receiver's loopback network namespace. Only use a dedicated local receiver, never a shared admin service. There is **no** standalone environment switch to allow private destinations.

## Delivery contract

The version 1 JSON envelope contains `id` (same as `webhook-id`), `type`, `version: 1`, `timestamp` (event occurrence time) and `data`. Email data contains `emailId`, `recipientId`, `attempt` (email attempt, not HTTP attempt), `source` (`sendock` or `provider`) and nullable `reason`. Fetch [recipient history](delivery.md) separately with `emails:read`. There are no recipient addresses, subjects or bodies. See [OpenAPI](openapi.json) `webhooks.lifecycle` and `WebhookPayload`.

Subscribe to `email.accepted`, `email.submitting`, `email.submitted`, `email.deferred`, `email.unknown`, `email.failed`, `email.suppressed`, `email.delivered`, `email.bounced`, `email.complained` and/or `email.rejected`. Notifications represent **history entries**, not transitions of a monotonic state machine. A local submission and SES Send can have distinct IDs. Provider feedback can arrive first. There is no ordering guarantee between events or endpoints. SMTP has no asynchronous feedback.

- PostgreSQL snapshots one payload per active subscriber in the originating transaction, unique by endpoint and event. No historical backfill. Only delivery UUIDs go to `sendock-webhooks`; the mail queue is independent. The worker leases due rows for 10 seconds and commits a numbered attempt before network I/O. Redis loss or a crashed relay cannot erase pending work. A 60-second expired claim can be redelivered, and stale completions cannot overwrite newer attempts.
- **At-least-once attempts, not guaranteed receipt.** Only a complete 2xx succeeds. Non-2xx, timeouts and connection errors retry with jitter between half and all of `min(3600, 5 × 4^(attempt−1))` seconds, rounded up. Default 8 total attempts per cycle. Exhaustion or a signing failure is terminal `failed`. Replay (409 unless failed and still eligible) starts another cycle with the same ID and exact body, a fresh timestamp/signature and preserved attempt history. No automatic replay of successful or cancelled deliveries.
- Worker options: `SENDOCK_WEBHOOK_ATTEMPTS` 1–20, `SENDOCK_WEBHOOK_TIMEOUT_MS` 1–30000 (default 5000 including DNS and response), `SENDOCK_WEBHOOK_CONCURRENCY` 1–100 (default 5). Monitor failed deliveries and oldest due rows. After [configured retention](operations.md#retention), terminal deliveries, payloads and attempts disappear together and replay returns 404. Expiring email timelines alone does not change webhooks.
- Validate on registration and every attempt. Reject credentials, fragments, non-public and mixed DNS answers. Pin one vetted address with the original TLS hostname, no redirects, no pooled socket reuse. Limit headers to 16 KiB and response bodies to 64 KiB. Also restrict worker egress at the network boundary: address checks cannot detect every private route behind globally numbered space. Capacity-plan for event fan-out; network failures don't block mail, but storage and host resources are shared.
