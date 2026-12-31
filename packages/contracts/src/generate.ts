import { writeFile } from "node:fs/promises";
import { z } from "zod";
import * as c from "./index.js";

const schema = (value: z.ZodType) => z.toJSONSchema(value, { io: "input" });
const models = {
  SendEmail: c.sendEmail,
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
      ...(parameters.includes(pathId) || input === "CreateKey"
        ? { 404: error("Not found in this organization") }
        : {}),
      ...(conflict ? { 409: error(conflict) } : {}),
      ...(input ? { 413: error("JSON exceeds 256 KiB") } : {}),
      500: error("Internal error"),
    },
  };
}
const conflict = "Ownership conflict or concurrent state change";
const spec = {
  openapi: "3.1.0",
  info: { title: "Sendock", version: "1.2.0" },
  servers: [{ url: "/v1" }],
  security: [{ bearer: [] }],
  components: {
    securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
    schemas: Object.fromEntries(
      Object.entries(models).map(([name, value]) => [name, schema(value)]),
    ),
  },
  paths: {
    "/emails": {
      post: operation("sendEmail", "emails:send. Durable acceptance or replay.", "Acceptance", {
        status: 202,
        input: "SendEmail",
        parameters: [{ name: "Idempotency-Key", in: "header", schema: schema(c.idempotencyKey) }],
        conflict: "Key already used for another request",
      }),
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
    "/suppressions": {
      get: operation(
        "listSuppressions",
        "suppressions:manage. Includes removed entries.",
        "SuppressionPage",
        { parameters: page },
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
  },
};
await writeFile(
  new URL("../../../docs/openapi.json", import.meta.url),
  `${JSON.stringify(spec, null, 2)}\n`,
);
