import { parseArgs } from "node:util";
import { Sendock, SendockError, verifyWebhook } from "sendock";

const help = `sendock [--json] <command>
  config                     Inspect endpoint and key presence
  doctor                     Check local Compose API and Mailpit
  send [--from ADDRESS] [--to ADDRESS] [--subject TEXT] [--text TEXT] [--idempotency-key ID]
       [--classification transactional|marketing] [--topic-id UUID]
  marketing query            Read MarketingQuery JSON from stdin (use --json for full records)
  marketing change           Apply MarketingChange JSON from stdin (real write)
  status EMAIL_ID            Show recipient outcomes
  webhook test ENDPOINT_ID   Queue a real test on a registered endpoint
  webhook status DELIVERY_ID Inspect webhook delivery
  webhook verify             Verify {body,headers} JSON from stdin with SENDOCK_WEBHOOK_SECRET
Set SENDOCK_BASE_URL and SENDOCK_API_KEY, or SENDOCK_DEV_KEY for local Compose.`;
const args = process.argv.slice(2);
const json = args.includes("--json");
class Usage extends Error {}

function port(value: string) {
  if (!/^\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535)
    throw new Usage("Expected a valid Compose host port.");
  return value;
}
function configuration() {
  const local = `http://127.0.0.1:${port(process.env.API_HOST_PORT ?? "3000")}/v1`;
  const url = new URL(process.env.SENDOCK_BASE_URL ?? local);
  url.pathname = url.pathname.replace(/\/+$/, "");
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (!loopback && url.protocol !== "https:") ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/v1")
  )
    throw new Usage("Use a versioned HTTPS base URL ending in /v1 (HTTP only on loopback).");
  const apiKey =
    process.env.SENDOCK_API_KEY ?? (loopback ? process.env.SENDOCK_DEV_KEY : undefined);
  return { baseUrl: url.href, apiKey };
}

async function readInput(maxKiB: number) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > maxKiB * 1024) throw new Usage(`Input exceeds ${maxKiB} KiB.`);
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}

async function verify() {
  if (!process.env.SENDOCK_WEBHOOK_SECRET) throw new Usage("Set SENDOCK_WEBHOOK_SECRET.");
  const input = await readInput(1024);
  if (typeof input?.body !== "string" || !input.headers)
    throw new Usage("Expected {body,headers}.");
  const { id, type } = verifyWebhook(input.body, input.headers, process.env.SENDOCK_WEBHOOK_SECRET);
  return { id, type, verified: true };
}

async function reachable(url: string) {
  try {
    return (await fetch(url, { redirect: "error", signal: AbortSignal.timeout(2500) })).ok;
  } catch {
    return false;
  }
}
async function run() {
  const string = { type: "string" } as const;
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      classification: string,
      "topic-id": string,
      from: string,
      to: string,
      subject: string,
      text: string,
      "idempotency-key": string,
    },
  });
  const [command, sub, id] = positionals;
  if (values.help || !command || command === "help") return { help };
  if (command !== "send" && Object.keys(values).some((k) => k !== "json"))
    throw new Usage("Message flags are for send only.");
  if (positionals.some((arg) => /\s/.test(arg)))
    throw new Usage("Unexpected whitespace in command or ID.");
  const action = positionals.join(" ");
  if (action === "webhook verify") return verify();
  if (action === "doctor") {
    const [api, mailpit] = await Promise.all([
      reachable(`http://127.0.0.1:${port(process.env.API_HOST_PORT ?? "3000")}/health`),
      reachable(`http://127.0.0.1:${port(process.env.MAILPIT_HOST_PORT ?? "8025")}/readyz`),
    ]);
    const devKey = Boolean(process.env.SENDOCK_DEV_KEY);
    if (!api || !mailpit || !devKey) process.exitCode = 1;
    return {
      api,
      mailpit,
      devKey,
      setup:
        "Export SENDOCK_DEV_KEY (openssl rand -hex 32), then docker compose up --build --wait. Keep the same key.",
    };
  }
  const { baseUrl, apiKey } = configuration();
  if (action === "config") return { baseUrl, keyConfigured: Boolean(apiKey) };
  const email = command === "status" && sub && positionals.length === 2;
  const webhook =
    command === "webhook" && (sub === "test" || sub === "status") && id && positionals.length === 3;
  const marketing = action === "marketing query" || action === "marketing change";
  if (action !== "send" && !email && !webhook && !marketing)
    throw new Usage("Invalid command or arguments. See --help.");
  if (!apiKey) throw new Usage("Set SENDOCK_API_KEY or a local SENDOCK_DEV_KEY.");
  const client = new Sendock({ baseUrl, apiKey });
  if (marketing) {
    const input = await readInput(256);
    if (typeof input?.action !== "string") throw new Usage("Expected JSON with an action.");
    const result =
      sub === "query" ? await client.marketingQuery(input) : await client.marketingChange(input);
    if (json) return result;
    return {
      success: true,
      ...(result.id && { id: result.id }),
      ...(result.count !== undefined && { count: result.count }),
    };
  }
  if (email) {
    const { id, status, recipients } = await client.getEmail(sub);
    return {
      id,
      status,
      recipients: recipients.map(({ id, status, attempts, reason, updatedAt }) => ({
        id,
        status,
        attempts,
        reason,
        updatedAt,
      })),
    };
  }
  if (webhook) {
    const delivery =
      sub === "test" ? await client.testWebhook(id) : await client.getWebhookDelivery(id);
    return {
      id: delivery.id,
      status: delivery.status,
      eventId: delivery.eventId,
      attempts: delivery.attempts,
      nextAttemptAt: delivery.nextAttemptAt,
    };
  }
  const { classification, "topic-id": topicId } = values;
  if (
    classification !== undefined &&
    classification !== "transactional" &&
    classification !== "marketing"
  )
    throw new Usage("Expected --classification transactional or marketing.");
  if (topicId !== undefined && classification !== "marketing")
    throw new Usage("--topic-id requires --classification marketing.");
  const key = values["idempotency-key"];
  const { id: emailId } = await client.sendEmail(
    {
      ...(classification !== undefined && { classification }),
      ...(topicId !== undefined && { topicId }),
      from: values.from ?? "hello@sendock.test",
      to: values.to ?? "reader@example.test",
      subject: values.subject ?? "Sendock test",
      text: values.text ?? "Captured locally.",
    },
    key === undefined ? {} : { idempotencyKey: key },
  );
  return { id: emailId, status: "accepted" };
}

try {
  const result = await run();
  console.log(
    json
      ? JSON.stringify(result)
      : "help" in result
        ? help
        : Object.entries(result)
            .map(
              ([key, value]) =>
                `${key}: ${typeof value === "object" ? JSON.stringify(value, null, 2) : value}`,
            )
            .join("\n"),
  );
} catch (error) {
  process.exitCode = 1;
  const failure =
    error instanceof SendockError
      ? { code: error.code, status: error.status, retryAfter: error.retryAfter }
      : {
          code: "invalid_input",
          message:
            error instanceof Usage
              ? error.message
              : "Check configuration, arguments and input. See --help.",
        };
  console.error(
    json
      ? JSON.stringify({ error: failure })
      : (failure.message ?? `${failure.code}${failure.status ? ` (HTTP ${failure.status})` : ""}`),
  );
}
