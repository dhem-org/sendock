import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { dashboardSpec } from "./dashboard-spec.js";
import * as c from "./index.js";

const schema = (value: z.ZodType) => z.toJSONSchema(value, { io: "input" });
const models = {
  SendEmail: c.sendEmail.meta({
    dependentSchemas: {
      topicId: {
        required: ["classification"],
        properties: { classification: { const: "marketing" } },
      },
    },
  }),
  MarketingQuery: c.marketingQuery,
  MarketingChange: c.marketingChange,
  MarketingResult: c.marketingResult,
  Acceptance: c.acceptance,
  Email: c.email,
  EventPage: c.eventPage,
  AddSuppression: c.addSuppression,
  Suppression: c.suppression,
  SuppressionPage: c.suppressionPage,
  Error: c.apiError,
  RegisterDomain: c.registerDomain,
  UpdateDomain: c.updateDomain,
  Domain: c.domain,
  DomainPage: c.domainPage,
  Verification: c.verification,
  CreateKey: c.createKey,
  RenameKey: c.renameKey,
  ApiKey: c.apiKey,
  IssuedKey: c.issuedKey,
  KeyPage: c.keyPage,
  Usage: c.usage,
  UsageSummary: c.usageSummary,
  Webhook: c.webhook,
  IssuedWebhook: c.issuedWebhook,
  CreateWebhook: c.createWebhook,
  UpdateWebhook: c.updateWebhook,
  WebhookPage: c.webhookPage,
  WebhookPayload: c.webhookPayload,
  WebhookDelivery: c.webhookDelivery,
  WebhookDeliveryPage: c.webhookDeliveryPage,
  WebhookAttemptPage: c.webhookAttemptPage,
};
type Model = keyof typeof models;
const content = (name: Model) => ({
  "application/json": { schema: { $ref: `#/components/schemas/${name}` } },
});
const error = (description: string) => ({ description, content: content("Error") });
const pathId = { name: "id", in: "path", required: true, schema: schema(c.resourceId) };
const id = [pathId];
const page = [
  { name: "after", in: "query", schema: schema(c.resourceId) },
  {
    name: "limit",
    in: "query",
    schema: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
];
function operation(
  operationId: string,
  description: string,
  output: Model | null,
  {
    status = 200,
    input,
    parameters = [],
    conflict,
  }: {
    status?: number;
    input?: Model;
    parameters?: object[];
    conflict?: string;
  } = {},
) {
  return {
    operationId,
    description,
    parameters,
    ...(input ? { requestBody: { required: true, content: content(input) } } : {}),
    responses: {
      [status]: {
        description: status === 204 ? "No content" : "Success",
        ...(output ? { content: content(output) } : {}),
      },
      400: error("Invalid request"),
      401: error("Invalid, expired or revoked bearer token"),
      403: error("Permission, delegation or sender denied"),
      ...(parameters.includes(pathId) || input === "CreateKey" || output === "MarketingResult"
        ? { 404: error("Not found in this organization") }
        : {}),
      ...(conflict ? { 409: error(conflict) } : {}),
      ...(input ? { 413: error("JSON exceeds 256 KiB") } : {}),
      429: {
        ...error("Request burst or recipient quota exceeded"),
        headers: {
          "Retry-After": {
            description: "Seconds until refill or UTC reset",
            schema: { type: "integer", minimum: 1 },
          },
        },
      },
      ...(description.startsWith("webhooks:manage")
        ? { 503: error("Webhook service not configured") }
        : {}),
      500: error("Internal error"),
    },
  };
}
const conflict = "Ownership conflict or concurrent state change";
const spec = {
  openapi: "3.1.0",
  info: { title: "Sendock", version: "1.3.0" },
  servers: [{ url: "/v1" }],
  security: [{ bearer: [] }],
  components: {
    securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
    schemas: Object.fromEntries(
      Object.entries(models).map(([name, value]) => [name, schema(value)]),
    ),
  },
  webhooks: {
    lifecycle: {
      post: {
        operationId: "receiveWebhook",
        security: [],
        description:
          "Standard Webhooks v1. Authenticate the raw bytes before parsing and deduplicate by webhook-id. No ordering guarantee.",
        parameters: ["webhook-id", "webhook-timestamp", "webhook-signature"].map((name) => ({
          name,
          in: "header",
          required: true,
          schema: { type: "string" },
        })),
        requestBody: { required: true, content: content("WebhookPayload") },
        responses: { "2XX": { description: "Durably received or already processed" } },
      },
    },
  },
  paths: {
    "/emails": {
      post: operation(
        "sendEmail",
        "emails:send for transactional mail (default); marketing:send for marketing mail. Only marketing accepts topicId. Durable acceptance or replay.",
        "Acceptance",
        {
          status: 202,
          input: "SendEmail",
          parameters: [{ name: "Idempotency-Key", in: "header", schema: schema(c.idempotencyKey) }],
          conflict: "Key already used for another request",
        },
      ),
    },
    "/emails/{id}": {
      get: operation("getEmail", "emails:read. Current recipient outcomes.", "Email", {
        parameters: id,
      }),
    },
    "/emails/{id}/events": {
      get: operation(
        "listEmailEvents",
        "emails:read. Append order, not provider time.",
        "EventPage",
        {
          parameters: [...id, ...page],
        },
      ),
    },
    "/marketing/query": {
      post: operation(
        "marketingQuery",
        "contacts:read. List or filter contacts, inspect contact detail and consent history, or get an overview of audiences, segments, topics and settings.",
        "MarketingResult",
        { input: "MarketingQuery" },
      ),
    },
    "/marketing/change": {
      post: operation(
        "marketingChange",
        "contacts:write; settings require marketing:manage. Import or update contacts, manage audiences, segments and topics, or record consent with evidence. Upsert never grants consent.",
        "MarketingResult",
        { input: "MarketingChange", conflict },
      ),
    },
    "/suppressions": {
      get: operation(
        "listSuppressions",
        "suppressions:manage. Includes removed entries.",
        "SuppressionPage",
        {
          parameters: [
            ...page,
            { in: "query", name: "address", schema: schema(c.suppression.shape.address) },
            { in: "query", name: "reason", schema: schema(c.suppression.shape.reason) },
          ],
        },
      ),
      post: operation("addSuppression", "suppressions:manage. Add a manual block.", "Suppression", {
        status: 201,
        input: "AddSuppression",
        conflict: "Active manual block exists",
      }),
    },
    "/suppressions/{id}": {
      delete: operation(
        "removeSuppression",
        "suppressions:manage. Retire this block without deleting history.",
        null,
        { status: 204, parameters: id },
      ),
    },
    "/domains/{id}/provision": {
      post: operation(
        "provisionDomain",
        "domains:manage and domains:provision. Provision a missing provider identity after verification.",
        "Verification",
        { parameters: id, conflict },
      ),
    },
    "/domains": {
      post: operation(
        "registerDomain",
        "domains:manage. Obtain a unique TXT challenge.",
        "Domain",
        { status: 201, input: "RegisterDomain", conflict },
      ),
      get: operation(
        "listDomains",
        "domains:manage. Active registrations by ascending ID.",
        "DomainPage",
        { parameters: page },
      ),
    },
    "/domains/{id}": {
      get: operation("getDomain", "domains:manage.", "Domain", { parameters: id }),
      patch: operation(
        "updateDomain",
        "domains:manage. Entering or leaving suspension also requires domains:suspend.",
        "Domain",
        { parameters: id, input: "UpdateDomain", conflict },
      ),
      delete: operation(
        "deleteDomain",
        "domains:manage. Suspended domains also require domains:suspend.",
        null,
        { parameters: id, status: 204, conflict },
      ),
    },
    "/domains/{id}/verify": {
      post: operation(
        "verifyDomain",
        "domains:manage. Check ownership and provider DNS; inspect record results even on HTTP 200.",
        "Verification",
        { parameters: id, conflict },
      ),
    },
    "/api-keys": {
      post: operation(
        "createApiKey",
        "keys:manage. Delegate a subset of your effective grant; save token now.",
        "IssuedKey",
        { status: 201, input: "CreateKey" },
      ),
      get: operation(
        "listApiKeys",
        "keys:manage. Includes revoked keys; ascending ID.",
        "KeyPage",
        { parameters: page },
      ),
    },
    "/api-keys/{id}": {
      get: operation("getApiKey", "keys:manage. Metadata only.", "ApiKey", { parameters: id }),
      patch: operation("renameApiKey", "keys:manage. Change display name only.", "ApiKey", {
        parameters: id,
        input: "RenameKey",
      }),
      delete: operation("revokeApiKey", "keys:manage. Immediately revoke.", null, {
        parameters: id,
        status: 204,
      }),
    },
    "/api-keys/{id}/rotate": {
      post: operation(
        "rotateApiKey",
        "keys:manage. Replace token without changing scope or expiration.",
        "IssuedKey",
        { parameters: id, conflict: "Expired, revoked or concurrently rotated" },
      ),
    },
    "/usage": {
      get: operation(
        "listUsage",
        "usage:read. Daily intake cohorts, newest UTC day first.",
        "Usage",
        {
          parameters: [
            {
              name: "days",
              in: "query",
              schema: { type: "integer", minimum: 1, maximum: 90, default: 30 },
            },
          ],
        },
      ),
    },
    "/usage/summary": {
      get: operation(
        "usageSummary",
        "usage:read. Current UTC day, month, limits and reputation.",
        "UsageSummary",
      ),
    },
    "/webhooks": {
      post: operation(
        "createWebhook",
        "webhooks:manage. Public HTTPS only; save the secret now.",
        "IssuedWebhook",
        { input: "CreateWebhook", status: 201, conflict: "Active endpoint limit reached" },
      ),
      get: operation(
        "listWebhooks",
        "webhooks:manage. Active and disabled endpoints.",
        "WebhookPage",
        { parameters: page },
      ),
    },
    "/webhooks/{id}": {
      get: operation("getWebhook", "webhooks:manage. Metadata only.", "Webhook", {
        parameters: id,
      }),
      patch: operation(
        "updateWebhook",
        "webhooks:manage. Disable with enabled=false. URL changes and disable invalidate pending work.",
        "Webhook",
        { parameters: id, input: "UpdateWebhook", conflict: "Active endpoint limit reached" },
      ),
      delete: operation(
        "deleteWebhook",
        "webhooks:manage. Retire endpoint and clear credentials.",
        null,
        { parameters: id, status: 204 },
      ),
    },
    "/webhooks/{id}/test": {
      post: operation("testWebhook", "webhooks:manage. Enqueue webhook.test.", "WebhookDelivery", {
        parameters: id,
        status: 202,
        conflict: "Disabled endpoint",
      }),
    },
    "/webhooks/{id}/rotate": {
      post: operation(
        "rotateWebhook",
        "webhooks:manage. Replace signing secret with five-minute overlap.",
        "IssuedWebhook",
        { parameters: id },
      ),
    },
    "/webhooks/{id}/deliveries": {
      get: operation(
        "listWebhookDeliveries",
        "webhooks:manage. Delivery history.",
        "WebhookDeliveryPage",
        { parameters: [...id, ...page] },
      ),
    },
    "/webhook-deliveries/{id}": {
      get: operation("getWebhookDelivery", "webhooks:manage. Delivery state.", "WebhookDelivery", {
        parameters: id,
      }),
    },
    "/webhook-deliveries/{id}/attempts": {
      get: operation(
        "listWebhookAttempts",
        "webhooks:manage. Individual attempt diagnostics.",
        "WebhookAttemptPage",
        { parameters: [...id, ...page] },
      ),
    },
    "/webhook-deliveries/{id}/replay": {
      post: operation(
        "replayWebhook",
        "webhooks:manage. Retry a terminal failure with the same payload and ID.",
        "WebhookDelivery",
        { parameters: id, status: 202, conflict: "Not failed or endpoint no longer eligible" },
      ),
    },
  },
};
await writeFile(
  new URL("../../../docs/openapi.json", import.meta.url),
  `${JSON.stringify(spec, null, 2)}\n`,
);
await writeFile(
  new URL("../../../docs/dashboard.openapi.json", import.meta.url),
  `${JSON.stringify(dashboardSpec, null, 2)}\n`,
);
