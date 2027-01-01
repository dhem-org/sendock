import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { guides, operations, site, source, publicGuide, publicMarkdown } from "./catalog.mjs";
import { example } from "./examples.mjs";
import { operationPage, reference, tabs } from "./reference.mjs";

// Only replace the two ignored output trees in this workspace.
if (JSON.parse(readFileSync("package.json", "utf8")).name !== "@sendock/docs")
  throw new Error("Run from apps/docs");
const content = "src/content/docs";
const assets = ".generated";
for (const dir of [content, assets]) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}
copyFileSync("src/mail.svg", `${assets}/mail.svg`);
copyFileSync(source, `${assets}/openapi.json`);
copyFileSync("../dashboard/public/mark.svg", `${assets}/mark.svg`);
const intro =
  "# Sendock\n\n> Transactional email for Node.js and Express 5. Development preview.\n";
const index = [
  intro,
  `- [OpenAPI 3.1](${site}/openapi.json)\n- [Complete documentation](${site}/llms-full.txt)`,
];
const full = [intro];
function save(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${text.trim()}\n`);
}
function page(slug, title, markdown, mdx) {
  const path = slug ? `docs/${slug}` : "docs";
  const frontmatter = {
    title,
    ...(!slug && {
      tableOfContents: false,
      prev: false,
      next: false,
      description: "Send transactional email from Node.js or Express 5 with Sendock.",
    }),
  };
  const agentPage = slug === "agents" || slug === "skills";
  const imports = agentPage
    ? `import {Tabs, TabItem} from "@astrojs/starlight/components";\nimport AgentSetup from "../../../components/AgentSetup.astro";`
    : mdx
      ? `import {Tabs, TabItem} from "@astrojs/starlight/components";\n${slug ? 'import Explorer from "../../../../components/Explorer.astro";' : ""}`
      : "";
  save(
    `${content}/${path}${slug ? "" : "/index"}.${mdx ? "mdx" : "md"}`,
    `---\n${JSON.stringify(frontmatter)}\n---\n${imports}\n\n${mdx ?? markdown}`,
  );
  const raw = publicMarkdown(path, title, markdown);
  save(`${assets}/${path}.md`, raw);
  index.push(`- [${title}](${site}/${path}.md)`);
  full.push(raw);
}
function guide(slug) {
  const { title, markdown } = publicGuide(slug);
  if (slug !== "agents" && slug !== "skills") return page(slug, title, markdown);
  // Keep every choice in plain Markdown; turn only the agent section into synced tabs.
  const mdx = markdown.replace(
    /(## Choose your agent\n[\s\S]*?)\n### ([\s\S]+?)(?=\n## )/,
    (_, intro, section) => {
      const choices = section
        .trim()
        .split("\n### ")
        .map((choice) => {
          const [label, ...body] = choice.split("\n");
          return `<TabItem label="${label}">\n\n${body.join("\n").trim()}\n\n</TabItem>`;
        });
      return `${intro}\n<AgentSetup ${slug === "agents" ? "mcp" : ""}>\n<Tabs syncKey="sendock-agent">\n${choices.join("\n")}\n</Tabs>\n</AgentSetup>\n`;
    },
  );
  page(slug, title, markdown, mdx);
}
const send = operations.find((op) => op.operationId === "sendEmail");
const start = `Send transactional email from Node.js or mount the same API in Express 5.\n\n[Quickstart](/docs/quickstart/) · [API reference](/docs/reference/)`;
const first =
  "## Send an email\n\nAfter the [local setup](/docs/quickstart/), send a message to Mailpit with your development key. A `202` means Sendock accepted the request, not that it reached an inbox.";
const links =
  "## Explore the guides\n\n- [API keys](/docs/api-keys/)\n- [Sender domains](/docs/domains/)\n- [Email delivery](/docs/delivery/)\n- [Webhooks](/docs/webhooks/)";
const formats =
  "## Documentation formats\n\n[Page Markdown](/docs.md) · [LLM index](/llms.txt) · [Full text](/llms-full.txt) · [OpenAPI](/openapi.json)";
for (const [group, items] of Object.entries(guides)) {
  index.push(`\n## ${group}\n`);
  for (const slug of Object.keys(items)) {
    if (slug) guide(slug);
    else
      page(
        "",
        "Sendock documentation",
        [start, first, tabs(send, example(send), false), links, formats].join("\n\n"),
        [first, tabs(send, example(send), true), formats].join("\n\n"),
      );
  }
}
index.push("\n## API reference\n");
page("reference", "API overview", reference());
for (const op of operations)
  page(op.slug, op.title, operationPage(op, false), operationPage(op, true));
save(`${assets}/llms.txt`, index.join("\n"));
save(`${assets}/llms-full.txt`, full.join("\n\n---\n\n"));
