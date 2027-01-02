import { groups, operations, spec } from "./catalog.mjs";
import { example, model, samples } from "./examples.mjs";

const code = (value) => `\`${value}\``;
const fence = (lang, value) => `\`\`\`${lang}\n${value}\n\`\`\``;
const json = (value) => fence("json", JSON.stringify(value, null, 2));
const table = (columns, rows) =>
  [columns, columns.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");

function describe(s) {
  if (s.const !== undefined) return code(s.const);
  if (s.oneOf)
    return s.oneOf.map((variant) => describe(variant.properties?.field ?? variant)).join(" or ");
  if (s.anyOf) return s.anyOf.map(describe).join(" or ");
  const parts = [
    s.items ? `array of ${describe(s.items)}` : code(s.format ?? [s.type].flat().join(" or ")),
  ];
  if (s.enum) parts.push(s.enum.map(code).join(", "));
  if (s.pattern && !s.format) parts.push(`pattern ${code(s.pattern)}`);
  for (const [key, label] of Object.entries({
    minLength: "min length",
    maxLength: "max length",
    minimum: "min",
    maximum: "max",
    minItems: "min items",
    maxItems: "max items",
    default: "default",
  })) {
    if (s[key] !== undefined) parts.push(`${label} ${s[key]}`);
  }
  if (s.uniqueItems) parts.push("unique items");
  if (s.description) parts.push(s.description);
  return parts.join(" · ");
}

function fields(schema, prefix = "") {
  return Object.entries(schema.properties ?? {}).flatMap(([key, s]) => {
    const field = prefix + key;
    return [
      [code(field), schema.required?.includes(key) ? "Yes" : "No", describe(s)],
      ...fields(s.items ?? s, field + (s.items ? "[]." : ".")),
    ];
  });
}
function schemaTable(schema) {
  if (schema.oneOf)
    return schema.oneOf
      .map((variant) => `### ${variant.properties.action.const}\n\n${schemaTable(variant)}`)
      .join("\n\n");
  const variants = schema.anyOf ?? [schema];
  const notes = [];
  if (schema.anyOf) {
    const alternatives = variants.map((v) => v.required.map(code).join(", "));
    notes.push(`Supply at least one complete set: ${alternatives.join(" **or** ")}.`);
  }
  if (schema.minProperties) notes.push(`Minimum fields: ${schema.minProperties}.`);
  if (variants.every((v) => v.additionalProperties === false))
    notes.push("Unknown fields are rejected.");
  const rows = fields(variants[0]);
  if (schema.anyOf)
    for (const row of rows) {
      if (!variants.every((v) => v.required.includes(row[0].slice(1, -1)))) row[1] = "Conditional";
    }
  return [...notes, table(["Field", "Required", "Type and constraints"], rows)].join("\n\n");
}

export function tabs(op, ex, mdx) {
  const blocks = samples(op, ex).map(([label, lang, sample]) =>
    mdx
      ? `<TabItem label="${label}">\n\n${fence(lang, sample)}\n\n</TabItem>`
      : `### ${label}\n\n${fence(lang, sample)}`,
  );
  return mdx ? `<Tabs syncKey="language">\n${blocks.join("\n")}\n</Tabs>` : blocks.join("\n\n");
}

export function reference() {
  const scheme = spec.components.securitySchemes[Object.keys(spec.security[0])[0]];
  if (scheme.scheme !== "bearer") throw new Error("Review authentication examples");
  return [
    `Use the standalone base ${code(spec.servers[0].url)} or replace it with your [Express mount](/docs/embedding/). [Download OpenAPI ${spec.openapi}](/openapi.json).`,
    "## Authentication",
    "Send `Authorization: Bearer <key>` from server-side code. [Create a scoped key](/docs/api-keys/) and keep it out of client bundles, logs and source control. A dashboard session is not a developer key.",
    "Examples use the local Compose API and `SENDOCK_DEV_KEY` as the environment variable. The seeded key only supports sending and reading emails. Other operations require a separately authorized key. Python uses `requests`. Replace example IDs. Only run copied commands against a disposable installation: unlike the offline explorer they make real requests.",
    "## Errors",
    "Check the HTTP status and `error.code`. For example, an invalid request can return:",
    json({ error: { code: "invalid_request" } }),
    schemaTable(spec.components.schemas.Error),
    ...Object.entries(groups).flatMap(([resource, label]) => [
      `## ${label}`,
      operations
        .filter((op) => op.path.split("/")[1] === resource)
        .map((op) => `- [${op.title}](/docs/${op.slug}/) — ${code(`${op.method} ${op.path}`)}`)
        .join("\n"),
    ]),
  ].join("\n\n");
}

const related = {
  emails: "delivery",
  marketing: "marketing",
  suppressions: "delivery/#suppressions",
  domains: "domains",
  "api-keys": "api-keys",
  usage: "usage",
  webhooks: "webhooks",
  "webhook-deliveries": "webhooks",
};
export function operationPage(op, mdx) {
  const ex = example(op);
  const { input, output, result, status, schema, data } = ex;
  const route = `${op.method} ${spec.servers[0].url}${op.path}`;
  const guide = related[op.path.split("/")[1]];
  const sections = [
    code(route),
    op.description,
    `[Bearer authentication](/docs/reference/#authentication) · [Related guide](/docs/${guide.includes("#") ? guide : `${guide}/`})`,
  ];
  if (op.parameters.length)
    sections.push(
      "## Parameters",
      table(
        ["Name", "In", "Required", "Constraints"],
        op.parameters.map((p) => [
          code(p.name),
          p.in,
          p.required ? "Yes" : "No",
          describe(p.schema),
        ]),
      ),
    );
  if (input)
    sections.push(
      "## Request body",
      `${code("application/json")} · ${op.requestBody.required ? "Required" : "Optional"}`,
      schemaTable(input.schema),
    );
  if (op.operationId === "sendEmail")
    sections.push(
      "Use a new idempotency key for each logical email. Retry the same payload with the same key. Acceptance does not mean delivery.",
    );
  sections.push(
    "## Request example",
    "Local API only. Copied commands make real requests. Use a disposable installation and an appropriately scoped key.",
  );
  if (result?.token || result?.secret)
    sections.push(
      "The response contains a one-time credential. For cURL, set `PRIVATE_DIR` to a fresh, owner-only directory and use `umask 077`. Store the credential securely.",
    );
  sections.push(tabs(op, ex, mdx));
  if (mdx)
    sections.push(
      `## Offline explorer`,
      `<Explorer config={${JSON.stringify({ schema, data, status, result })}} />`,
    );
  sections.push(
    `## Response ${status}`,
    output ? "Example response with synthetic values:" : op.responses[status].description,
  );
  if (output) sections.push(json(result), schemaTable(output.schema));
  const errors = Object.entries(op.responses)
    .filter(([status]) => Number(status) >= 400)
    .map(([status, r]) => {
      if (model(r).name !== "Error") throw new Error("Review error shape");
      return [
        code(status),
        [
          r.description,
          ...Object.entries(r.headers ?? {}).map(([key, h]) => `${code(key)}: ${h.description}`),
        ].join(" · "),
      ];
    });
  sections.push(
    "## Errors",
    "[JSON error envelope and codes](/docs/reference/#errors)",
    table(["Status", "Meaning"], errors),
  );
  return sections.join("\n\n");
}
