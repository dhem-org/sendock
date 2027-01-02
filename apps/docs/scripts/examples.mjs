import { Validator } from "@cfworker/json-schema";
import { spec } from "./catalog.mjs";

// Only synthetic data. These are examples, not live server responses.
const id = "01951a41-e590-757a-9296-7d7b82b51240";
const createdAt = "2026-01-15T10:00:00Z";
const address = "reader@example.test";
const name = "news.example.com";
const request = {
  SendEmail: {
    from: "hello@sendock.test",
    to: address,
    subject: "First receipt",
    text: "Captured locally.",
  },
  MarketingChange: { action: "upsert", contacts: [{ email: address }] },
  MarketingQuery: { action: "list", limit: 25 },
  AddSuppression: { address },
  RegisterDomain: { name },
  UpdateDomain: { state: "disabled" },
  CreateKey: { name: "Receipts", permissions: ["emails:send"] },
  RenameKey: { name: "Order receipts" },
  CreateWebhook: { url: "https://example.com/events", events: ["email.delivered"] },
  UpdateWebhook: { enabled: false },
};
const challenge = { type: "TXT", name: `_sendock.${name}`, expected: "<verification value>" };
const domain = {
  id,
  createdAt,
  name,
  state: "enabled",
  ownership: "pending",
  challenge,
  providerReady: null,
  verifiedAt: null,
};
const key = {
  id,
  createdAt,
  ...request.CreateKey,
  prefix: "sd_example1",
  domainId: null,
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
};
const webhook = { id, createdAt, ...request.CreateWebhook, enabled: true };
const empty = { data: [], nextCursor: null };
const zero = {
  accepted: 0,
  submitted: 0,
  suppressed: 0,
  delivered: 0,
  bounced: 0,
  hardBounced: 0,
  complained: 0,
  failed: 0,
  reserved: 0,
  unknown: 0,
  billable: 0,
};
const responses = {
  MarketingResult: { contacts: [{ id, email: address, status: "pending", createdAt }] },
  Acceptance: { id },
  Email: {
    id,
    createdAt,
    from: request.SendEmail.from,
    subject: request.SendEmail.subject,
    status: "accepted",
    recipients: [
      {
        id: "01951a41-e590-757a-9296-7d7b82b51241",
        address,
        reason: null,
        messageId: null,
        updatedAt: createdAt,
        status: "accepted",
        attempts: 0,
      },
    ],
  },
  EventPage: {
    data: [
      {
        id: "01951a41-e590-757a-9296-7d7b82b51242",
        recipientId: "01951a41-e590-757a-9296-7d7b82b51241",
        attempt: 0,
        status: "accepted",
        source: "sendock",
        reason: null,
        messageId: null,
        occurredAt: createdAt,
        recordedAt: createdAt,
      },
    ],
    nextCursor: null,
  },
  SuppressionPage: empty,
  DomainPage: empty,
  KeyPage: empty,
  WebhookPage: empty,
  WebhookDeliveryPage: empty,
  WebhookAttemptPage: empty,
  Suppression: {
    id,
    address,
    createdAt,
    reason: "manual",
    removedAt: null,
    recipientId: null,
    createdByKeyId: null,
    removedByKeyId: null,
  },
  Domain: domain,
  Verification: {
    domain: { ...domain, ownership: "verified", verifiedAt: createdAt },
    ownership: {
      ...challenge,
      actual: [challenge.expected],
      status: "match",
      message: "TXT record matches",
    },
    provider: [],
  },
  ApiKey: key,
  IssuedKey: { ...key, token: "<one-time token>" },
  Usage: { data: [{ ...zero, date: "2026-01-15" }] },
  UsageSummary: {
    today: zero,
    month: zero,
    dailyLimit: null,
    monthlyLimit: null,
    suspended: false,
    mode: "production",
    reputation: { days: 0, submitted: 0, hardBounceRate: null, complaintRate: null },
  },
  Webhook: webhook,
  IssuedWebhook: { ...webhook, secret: "<one-time secret>" },
  WebhookDelivery: {
    id,
    endpointId: "01951a41-e590-757a-9296-7d7b82b51242",
    eventId: "01951a41-e590-757a-9296-7d7b82b51243",
    type: "webhook.test",
    status: "pending",
    attempts: 0,
    replays: 0,
    createdAt,
    nextAttemptAt: createdAt,
  },
};

export function model(message) {
  const ref = message.content["application/json"].schema.$ref;
  const name = ref.split("/").at(-1);
  const schema = spec.components.schemas[name];
  if (!schema) throw new Error(`Unknown schema ${ref}`);
  return { name, schema };
}

function check(label, schema, value) {
  const result = new Validator(schema, { draft: "2020-12", formatAssertions: true }).validate(
    value,
  );
  if (!result.valid) throw new Error(`${label}: ${JSON.stringify(result.errors)}`);
}

export function example(op) {
  const input = op.requestBody && model(op.requestBody);
  const [status, response] = Object.entries(op.responses).find(([code]) => code.startsWith("2"));
  const output = response.content && model(response);
  const data = {};
  const properties = {};
  const required = [];
  let path = spec.servers[0].url + op.path;
  const headers = {};
  for (const p of op.parameters) {
    properties[p.name] = p.schema;
    if (p.required) required.push(p.name);
    if (p.in === "path") {
      data[p.name] = id;
      path = path.replace(`{${p.name}}`, id);
    } else if (p.in === "header") {
      headers[p.name] = data[p.name] = "receipt-001";
    }
  }
  if (input) {
    properties.body = input.schema;
    if (op.requestBody.required) required.push("body");
    data.body = request[input.name];
    headers["Content-Type"] = "application/json";
  }
  const schema = { type: "object", properties, required, additionalProperties: false };
  check(op.operationId, schema, data);
  const result = output && { ...responses[output.name] };
  if (op.method === "PATCH") Object.assign(result, data.body);
  if (op.operationId === "testWebhook") result.endpointId = data.id;
  if (op.operationId === "replayWebhook") result.replays = 1;
  if (output) check(op.operationId, output.schema, result);
  return {
    input,
    output,
    status,
    result,
    schema,
    data,
    headers,
    url: `http://127.0.0.1:3000${path}`,
  };
}

export function samples(op, { data, headers, url }) {
  const sensitive = ["createApiKey", "rotateApiKey", "createWebhook", "rotateWebhook"].includes(
    op.operationId,
  );
  const curl = [
    `printf 'Authorization: Bearer %s\\n' "$SENDOCK_DEV_KEY" |`,
    `curl -H @- ${sensitive ? `--fail-with-body -o "\${PRIVATE_DIR:?Set a private directory}/issued.json"` : "-i"} -X ${op.method}`,
    `'${url}'`,
    ...Object.entries(headers).map(([k, v]) => `-H '${k}: ${v}'`),
    ...(data.body ? [`-d '${JSON.stringify(data.body, null, 2)}'`] : []),
  ];
  const extra = Object.entries(headers)
    .map(([k, v]) => `    "${k}": "${v}",\n`)
    .join("");
  const body = data.body && JSON.stringify(data.body, null, 2).replaceAll("\n", "\n  ");
  return [
    ["cURL", "bash", curl.join(" \\\n  ")],
    [
      "Node.js",
      "js",
      `const response = await fetch("${url}", {
  method: "${op.method}",
  redirect: "error",
  headers: {
    Authorization: "Bearer " + process.env.SENDOCK_DEV_KEY,
${extra}  },${body ? `\n  body: JSON.stringify(${body}),` : ""}
});
if (!response.ok) throw new Error(\`HTTP \${response.status}\`);${op.responses[204] ? "" : "\nconst result = await response.json();"}`,
    ],
    [
      "Python",
      "python",
      `import os
import requests

response = requests.request(
    "${op.method}", "${url}",
    headers={
        "Authorization": "Bearer " + os.environ["SENDOCK_DEV_KEY"],
${extra.replace(/^ {4}/gm, "        ")}    },${
        body
          ? `\n    json=${body
              .replaceAll("\n", "\n  ")
              .replace(/: false/g, ": False")
              .replace(/: true/g, ": True")},`
          : ""
      }
    allow_redirects=False,
    timeout=10,
)
response.raise_for_status()${op.responses[204] ? "" : "\nresult = response.json()"}`,
    ],
  ];
}
