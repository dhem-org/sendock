import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { acceptance, apiError, email, emailId, idempotencyKey, sendEmail } from "./index.js";

const schema = (value: z.ZodType) => z.toJSONSchema(value, { io: "input" });
const content = (name: string) => ({
  "application/json": { schema: { $ref: `#/components/schemas/${name}` } },
});
const error = (description: string) => ({ description, content: content("Error") });
const errors = {
  400: error("Invalid request"),
  401: error("Invalid or revoked bearer token"),
  403: error("Missing permission or unverified sender"),
  500: error("Internal error"),
};
const spec = {
  openapi: "3.1.0",
  info: { title: "Sendock", version: "1.0.0" },
  servers: [{ url: "/v1" }],
  security: [{ bearer: [] }],
  components: {
    securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
    schemas: {
      SendEmail: schema(sendEmail),
      Acceptance: schema(acceptance),
      Email: schema(email),
      Error: schema(apiError),
    },
  },
  paths: {
    "/emails": {
      post: {
        operationId: "sendEmail",
        parameters: [{ name: "Idempotency-Key", in: "header", schema: schema(idempotencyKey) }],
        requestBody: { required: true, content: content("SendEmail") },
        responses: {
          ...errors,
          202: { description: "Durably accepted or replayed", content: content("Acceptance") },
          409: error("Key already used for another request"),
          413: error("JSON exceeds 256 KiB"),
        },
      },
    },
    "/emails/{id}": {
      get: {
        operationId: "getEmail",
        parameters: [{ name: "id", in: "path", required: true, schema: schema(emailId) }],
        responses: {
          ...errors,
          200: { description: "Current recipient outcomes", content: content("Email") },
          404: error("Not found"),
        },
      },
    },
  },
};
await writeFile(
  new URL("../../../docs/openapi.json", import.meta.url),
  `${JSON.stringify(spec, null, 2)}\n`,
);
