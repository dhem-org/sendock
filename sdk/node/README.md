# Sendock TypeScript SDK

Use the official MIT client from server-side ESM on Node.js 22+ or Bun. No runtime dependencies. The npm package is not published yet. From the repository root, run `bun install --frozen-lockfile`, then `bun run --cwd sdk/node build`. To use in another project, run `npm pack` inside `sdk/node` and install the resulting tarball with npm or Bun.

## Send and track

Set SENDOCK_BASE_URL to the full versioned endpoint, e.g. `http://127.0.0.1:3000/v1` locally. Use HTTPS in production. Set SENDOCK_API_KEY to a key with emails:send and emails:read. Use a verified sender.

```ts
import { Sendock, SendockError } from "sendock";

const client = new Sendock({
  apiKey: process.env.SENDOCK_API_KEY!,
  baseUrl: process.env.SENDOCK_BASE_URL!,
  timeoutMs: 30_000,
  maxRetries: 2,
});

try {
  const { id } = await client.sendEmail(
    { from: "hello@sendock.test", to: "reader@example.test", subject: "Receipt", text: "Thanks!" },
    { idempotencyKey: "order:42:receipt", signal: AbortSignal.timeout(45_000) },
  );
  const page = await client.listEmailEvents(id, { limit: 10 });
  if (page.nextCursor) await client.listEmailEvents(id, { after: page.nextCursor });
} catch (error) {
  if (error instanceof SendockError) console.error(error.status, error.code, error.retryAfter);
  else throw error;
}
```

A returned ID means acceptance, not delivery. Methods use the public OpenAPI operation IDs, e.g. `getDomain`, `listSuppressions` and `usageSummary`. Import types such as `SendEmail` and `WebhookPayload` directly from `sendock`. The last options argument accepts a per-attempt timeout in milliseconds and an AbortSignal covering requests and backoff. Cancellation propagates as an abort rather than an API error.

## Contacts and marketing

Use contacts:write for changes (marketing:manage instead for settings) and contacts:read for queries. This example writes a synthetic contact. Upserting does not subscribe or resubscribe anyone.

```ts
await client.marketingChange({
  action: "upsert",
  contacts: [{ email: "reader@example.test", tags: ["beta"], properties: { visits: 3 } }],
});
const page = await client.marketingQuery({ action: "list", limit: 20 });
if (page.cursor) await client.marketingQuery({ action: "list", limit: 20, cursor: page.cursor });
```

Use `detail` for history and `overview` for topics, audiences, segments and settings. Only record consent with explicit evidence. Keep contact data and confirmation URLs private. For a permitted marketing send use marketing:send and set `classification` to `marketing` in the message, optionally with `topicId`. The default is transactional, not a fallback for blocked marketing mail.

## Retries and errors

Only GET requests and sends with an explicit idempotency key retry. Keep the same key and content for one logical submission, even after a timeout. A key is scoped to your organization. A changed payload returns 409. Never repeat an unkeyed send automatically: the original may already have been accepted.

By default, network errors, timeouts and HTTP 408, 429, 500, 502, 503 and 504 get up to two retries. Delays start at 250 ms and double to a maximum of 8 seconds. The server's Retry-After in seconds is a minimum; above 60 seconds the error is returned immediately for scheduling later. Redirects are not followed. Set the retry count to zero to disable retries.

## Verify incoming events

Use the endpoint signing secret, not the developer key or installation encryption key. Pass the original body before JSON middleware. Verification checks the timestamp within 300 seconds, supports overlapping signatures during rotation and checks the signed event ID. It does not validate every payload field. Deduplicate by event ID in durable storage before acknowledging with 2xx.

```ts
import { verifyWebhook } from "sendock";

function authenticate(raw: Uint8Array, headers: Headers, secret: string) {
  return verifyWebhook(raw, headers, secret); // throws SendockError: invalid_webhook
}
```

## Run the local example

With the local Mailpit stack running, set SENDOCK_API_KEY, SENDOCK_BASE_URL and a stable SENDOCK_SEND_ID. From the repository root run `bun sdk/node/examples/send.ts`.
