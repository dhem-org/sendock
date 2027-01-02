import { readFileSync } from "node:fs";

export const site = new URL(process.env.DOCS_ORIGIN || "https://sendock.dhem.io").origin;
export const source = new URL("../../../docs/openapi.json", import.meta.url);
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
  "Developer Tools": {
    cli: "CLI",
    agents: "MCP server",
    skills: "Agent skills",
    "machine-readable": "Machine-readable docs",
  },
  Guides: {
    "api-keys": "API keys",
    domains: "Sender domains",
    delivery: "Email delivery",
    marketing: "Contacts and consent",
    webhooks: "Webhooks",
    usage: "Usage and limits",
  },
  "Self-hosting": {
    licensing: "Licensing FAQ",
    operations: "Production operations",
    dashboard: "Dashboard",
    ses: "Amazon SES",
    "marketing-runtime": "Marketing delivery",
  },
};
export function publicGuide(slug) {
  let text;
  if (slug === "quickstart") {
    const readme = readFileSync(new URL("../README.md", source), "utf8");
    const end = readme.indexOf("## Development and reference");
    if (end < 0) throw new Error("Missing end of public README quickstart");
    text = readme
      .slice(0, end)
      .replace("# Sendock", "# Quickstart")
      .replaceAll("](docs/", "](")
      .replaceAll("](examples/", "](../examples/");
  } else text = readFileSync(new URL(`${slug}.md`, source), "utf8");
  const [heading, ...body] = text.split("\n");
  if (!heading.startsWith("# ")) throw new Error(`Missing title: ${slug}`);
  const markdown = body
    .join("\n")
    .replace(/<!-- repo-only:start -->[\s\S]*?<!-- repo-only:end -->/g, "")
    .replaceAll("](../README.md)", "](/docs/quickstart/)")
    .replace(/\]\(([a-z-]+)\.md(?=[#)])/g, "](/docs/$1/")
    .replaceAll("](openapi.json)", "](/openapi.json)")
    .replaceAll("](../", "](https://github.com/dhem-org/sendock/blob/main/")
    .trim();
  return { title: heading.slice(2), markdown };
}
export function publicMarkdown(path, title, markdown, origin = site) {
  const raw = `# ${title}\n\n${markdown}`
    .replaceAll("](#", `](${origin}/${path}/#`)
    .replace(/\]\(\/(docs\b|openapi\.json|llms(?:-full)?\.txt)/g, `](${origin}/$1`);
  if (/dashboard\.openapi|\/api\/dashboard|repo-only:/.test(raw))
    throw new Error(`Private guide content: ${path}`);
  return `${raw.trim()}\n`;
}
export const groups = {
  emails: "Emails",
  marketing: "Marketing",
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
