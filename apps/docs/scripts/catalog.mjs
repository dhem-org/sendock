import { readFileSync } from "node:fs";

export const site = new URL(process.env.DOCS_ORIGIN || "https://sendock.dhem.io").origin;
export const source = "../../docs/openapi.json";
export const spec = JSON.parse(readFileSync(source, "utf8"));
export const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([verb, operation]) => {
    const words = operation.operationId.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
    const title = (words[0].toUpperCase() + words.slice(1)).replace(/\bapi\b/g, "API");
    return {
      ...operation,
      path,
      method: verb.toUpperCase(),
      title,
      slug: `reference/${words.replaceAll(" ", "-")}`,
    };
  }),
);

export const guides = {
  "Get started": { "": "Overview", quickstart: "Quickstart", embedding: "Express integration" },
  SDKs: { "sdk-node": "TypeScript", "sdk-python": "Python" },
  Guides: {
    "api-keys": "API keys",
    domains: "Sender domains",
    delivery: "Email delivery",
    webhooks: "Webhooks",
    usage: "Usage and limits",
  },
  "Self-hosting": { dashboard: "Dashboard", ses: "Amazon SES" },
};
export const groups = {
  emails: "Emails",
  suppressions: "Suppressions",
  domains: "Domains",
  "api-keys": "API keys",
  usage: "Usage",
  webhooks: "Webhooks",
  "webhook-deliveries": "Webhook deliveries",
};
const item = (slug, label) => ({ slug: slug ? `docs/${slug}` : "docs", label });
export const sidebar = [
  ...Object.entries(guides).map(([label, pages]) => ({
    label,
    items: Object.entries(pages).map(([slug, title]) => item(slug, title)),
  })),
  {
    label: "API reference",
    items: [
      item("reference", "API overview"),
      ...Object.entries(groups).map(([resource, label]) => ({
        label,
        collapsed: true,
        items: operations
          .filter((op) => op.path.split("/")[1] === resource)
          .map((op) => item(op.slug, op.title)),
      })),
    ],
  },
];
