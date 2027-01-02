import { z } from "zod";
import * as c from "./index.js";

// This is not the developer API. Keep cookie and identity-provider security
// definitions out of SDK generation and share resource schemas by reference.
const models = {
  Session: c.dashboardSession,
  Team: c.team,
  NewOrganization: c.newOrganization,
  Invitation: c.invitation,
  AcceptInvitation: c.acceptInvitation,
  Role: c.memberRole,
  Progress: c.onboarding,
  ExpireKey: c.expireKey,
  EmailPage: c.emailPage,
  TestEmail: c.testEmail,
  OrganizationId: z.object({ id: c.resourceId }),
};
const resources = [
  "MarketingQuery",
  "MarketingChange",
  "MarketingResult",
  "Domain",
  "DomainPage",
  "UpdateDomain",
  "RenameKey",
  "CreateKey",
  "RegisterDomain",
  "Verification",
  "ApiKey",
  "KeyPage",
  "IssuedKey",
  "Acceptance",
  "Email",
  "EventPage",
  "Webhook",
  "WebhookPage",
  "IssuedWebhook",
  "CreateWebhook",
  "UpdateWebhook",
  "WebhookDelivery",
  "WebhookDeliveryPage",
  "WebhookAttemptPage",
  "WebhookPayload",
  "Suppression",
  "SuppressionPage",
  "AddSuppression",
  "Usage",
  "UsageSummary",
  "Error",
] as const;
type Model = keyof typeof models | (typeof resources)[number];
const content = (name: Model) => ({
  "application/json": { schema: { $ref: `#/components/schemas/${name}` } },
});
const header = (name: string, schema: object) => ({ in: "header", name, required: true, schema });
const org = "/organizations/{orgId}";
const paths: Record<string, Record<string, unknown>> = {};
function route(
  method: "get" | "post" | "patch" | "delete",
  path: string,
  operationId: string,
  output?: Model,
  input?: Model,
  status = output ? 200 : 204,
) {
  const parameters: object[] = [header("X-Sendock-Dashboard", { type: "string", const: "1" })];
  if (method !== "get")
    parameters.push(header("Origin", { type: "string", description: "Configured UI origin" }));
  for (const [, name] of path.matchAll(/\{(\w+)\}/g))
    parameters.push({
      in: "path",
      name,
      required: true,
      schema: { type: "string", format: "uuid" },
    });
  if (output === "Usage")
    parameters.push({
      in: "query",
      name: "days",
      schema: { type: "integer", minimum: 1, maximum: 90, default: 30 },
    });
  if (output === "EmailPage") {
    for (const [name, schema] of Object.entries(c.emailFilters.shape)) {
      parameters.push({
        in: "query",
        name,
        schema: z.toJSONSchema(schema.unwrap(), { io: "input" }),
      });
    }
  } else if (output?.endsWith("Page"))
    parameters.push(
      {
        in: "query",
        name: "limit",
        schema: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      },
      { in: "query", name: "after", schema: { type: "string", format: "uuid" } },
    );
  if (output === "SuppressionPage")
    for (const name of ["address", "reason"] as const)
      parameters.push({ in: "query", name, schema: z.toJSONSchema(c.suppression.shape[name]) });
  if (input === "TestEmail")
    parameters.push({
      in: "header",
      name: "Idempotency-Key",
      schema: z.toJSONSchema(c.idempotencyKey),
    });
  paths[path] ??= {};
  paths[path][method] = {
    operationId,
    parameters,
    ...(input ? { requestBody: { required: true, content: content(input) } } : {}),
    responses: {
      [status]: output
        ? { description: "Success", content: content(output) }
        : { description: "No content" },
      default: { $ref: "#/components/responses/Error" },
    },
  };
}
route("get", "/session", "session", "Session");
route("post", "/organizations", "createOrganization", "OrganizationId", "NewOrganization", 201);
route("post", "/invitations/accept", "acceptInvitation", "OrganizationId", "AcceptInvitation");
route("post", `${org}/marketing/query`, "marketingQuery", "MarketingResult", "MarketingQuery");
route("post", `${org}/marketing/change`, "marketingChange", "MarketingResult", "MarketingChange");
route("get", `${org}/members`, "listTeam", "Team");
route("patch", `${org}/members/{id}`, "changeRole", undefined, "Role");
route("delete", `${org}/members/{id}`, "removeMember");
route("post", `${org}/members/{id}/transfer`, "transferOwnership");
route("post", `${org}/invitations`, "invite", undefined, "Invitation");
route("delete", `${org}/invitations/{id}`, "cancelInvitation");
route("post", `${org}/progress`, "setOnboarding", undefined, "Progress");
route("get", `${org}/domains`, "listDomains", "DomainPage");
route("post", `${org}/domains`, "registerDomain", "Domain", "RegisterDomain", 201);
route("get", `${org}/domains/{id}`, "getDomain", "Domain");
route("post", `${org}/domains/{id}/verify`, "verifyDomain", "Verification");
route("post", `${org}/domains/{id}/provision`, "provisionDomain", "Verification");
route("get", `${org}/api-keys`, "listKeys", "KeyPage");
route("post", `${org}/api-keys`, "createKey", "IssuedKey", "CreateKey", 201);
route("patch", `${org}/domains/{id}`, "updateDomain", "Domain", "UpdateDomain");
route("delete", `${org}/domains/{id}`, "deleteDomain");
route("patch", `${org}/api-keys/{id}`, "renameKey", "ApiKey", "RenameKey");
route("delete", `${org}/api-keys/{id}`, "revokeKey");
route("post", `${org}/api-keys/{id}/rotate`, "rotateKey", "IssuedKey");
route("post", `${org}/api-keys/{id}/expire`, "expireKey", "ApiKey", "ExpireKey");
route("get", `${org}/emails`, "listEmails", "EmailPage");
route("post", `${org}/emails`, "testSend", "Acceptance", "TestEmail", 202);
route("get", `${org}/emails/{id}`, "getEmail", "Email");
route("get", `${org}/emails/{id}/events`, "emailEvents", "EventPage");
route("get", `${org}/webhooks`, "listWebhooks", "WebhookPage", undefined, 200);
route("post", `${org}/webhooks`, "createWebhook", "IssuedWebhook", "CreateWebhook", 201);
route("patch", `${org}/webhooks/{id}`, "updateWebhook", "Webhook", "UpdateWebhook", 200);
route("delete", `${org}/webhooks/{id}`, "deleteWebhook", undefined, undefined, 204);
route("post", `${org}/webhooks/{id}/rotate`, "rotateWebhook", "IssuedWebhook", undefined, 200);
route("post", `${org}/webhooks/{id}/test`, "testWebhook", "WebhookDelivery", undefined, 202);
route(
  "get",
  `${org}/webhooks/{id}/deliveries`,
  "deliveriesWebhook",
  "WebhookDeliveryPage",
  undefined,
  200,
);
route(
  "get",
  `${org}/webhook-deliveries/{id}/attempts`,
  "attemptsWebhookDelivery",
  "WebhookAttemptPage",
  undefined,
  200,
);
route(
  "get",
  `${org}/webhook-deliveries/{id}/payload`,
  "payloadWebhookDelivery",
  "WebhookPayload",
  undefined,
  200,
);
route(
  "post",
  `${org}/webhook-deliveries/{id}/replay`,
  "replayWebhookDelivery",
  "WebhookDelivery",
  undefined,
  202,
);
route(
  "get",
  `${org}/webhook-deliveries/{id}`,
  "deliveryWebhookDelivery",
  "WebhookDelivery",
  undefined,
  200,
);
route("get", `${org}/suppressions`, "listSuppressions", "SuppressionPage", undefined, 200);
route("post", `${org}/suppressions`, "addSuppression", "Suppression", "AddSuppression", 201);
route("delete", `${org}/suppressions/{id}`, "removeSuppression", undefined, undefined, 204);
route("get", `${org}/usage`, "listUsage", "Usage", undefined, 200);
route("get", `${org}/usage/summary`, "usageSummary", "UsageSummary", undefined, 200);
export const dashboardSpec = {
  openapi: "3.1.0",
  info: {
    title: "Sendock dashboard",
    version: "0.1.0",
    description:
      "Private UI contract. Exactly one identity mode per installation. Embedded hosts may supply their own authenticated session instead. Developer API keys are not accepted.",
  },
  servers: [{ url: "/api/dashboard" }],
  security: [{ session: [] }, { localSession: [] }, { logto: [], profile: [] }],
  components: {
    securitySchemes: {
      session: { type: "apiKey", in: "cookie", name: "__Secure-sendock.session_token" },
      localSession: { type: "apiKey", in: "cookie", name: "sendock.session_token" },
      logto: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      profile: { type: "apiKey", in: "header", name: "X-Sendock-Profile" },
    },
    responses: {
      Error: {
        description:
          "Invalid request, authentication, permission, tenant, state, limit or service error",
        content: content("Error"),
      },
    },
    schemas: {
      ...Object.fromEntries(
        Object.entries(models).map(([name, schema]) => [
          name,
          z.toJSONSchema(schema, { io: "input" }),
        ]),
      ),
      ...Object.fromEntries(
        resources.map((name) => [name, { $ref: `./openapi.json#/components/schemas/${name}` }]),
      ),
    },
  },
  paths,
};
