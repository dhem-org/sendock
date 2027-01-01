import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { parseHTML } from "linkedom";
import { guides, operations, site, source } from "./catalog.mjs";

const files = new Set(readdirSync("dist", { recursive: true }));
const read = (file) => readFileSync(`dist/${file}`, "utf8");
assert.equal(read("openapi.json"), readFileSync(source, "utf8"));
assert(files.has("pagefind/pagefind.js"), "Missing search index");
const pages = new Map();
for (const file of files) {
  if (!file.endsWith(".html")) continue;
  const { document } = parseHTML(read(file));
  pages.set(file, document);
}
const errors = new Set();
function check(file, href) {
  const url = new URL(href, `${site}/${file}`);
  const repository = "https://github.com/dhem-org/sendock/blob/main/";
  if (url.href.startsWith(repository)) {
    const sourcePath = decodeURIComponent(url.pathname.slice(new URL(repository).pathname.length));
    if (!existsSync(`../../${sourcePath}`)) errors.add(`${file}: ${href}`);
    return;
  }
  if (url.origin !== site) return;
  const target =
    decodeURIComponent(url.pathname.slice(1)).replace(/\/$/, "/index.html") || "index.html";
  const fragment = decodeURIComponent(url.hash.slice(1));
  if (
    !files.has(target) ||
    (fragment && pages.has(target) && !pages.get(target).getElementById(fragment))
  )
    errors.add(`${file}: ${href}`);
}
assert(![...files].some((path) => path.includes("dashboard.openapi")), "Private spec in output");
assert(pages.has("docs/reference/index.html"), "Missing API overview");
const index = read("llms.txt");
const full = read("llms-full.txt");
for (const [file, doc] of pages) {
  for (const node of doc.querySelectorAll(
    'a[href],link[rel="stylesheet"],link[rel="icon"],img[src],script[src]',
  ))
    check(file, node.getAttribute("href") ?? node.getAttribute("src"));
  if (!file.startsWith("docs/")) continue;
  const markdown = file.replace("/index.html", ".md");
  assert(index.includes(`(${site}/${markdown})`), `Not indexed: ${file}`);
  assert(full.includes(read(markdown).trim()), `Missing from llms-full: ${file}`);
  assert.doesNotMatch(read(file), /dashboard\.openapi|\/api\/dashboard|repo-only:/);
}
for (const file of files) {
  if (!file.endsWith(".md") && !file.startsWith("llms")) continue;
  const text = read(file);
  assert.doesNotMatch(text, /dashboard\.openapi|\/api\/dashboard|repo-only:|<TabItem|<Explorer/);
  for (const [, href] of text.matchAll(/\]\(([^)]+)\)/g)) check(file, href);
}
for (const slug of Object.values(guides).flatMap(Object.keys))
  assert(pages.has(`docs/${slug ? `${slug}/` : ""}index.html`));
assert.equal(new Set(operations.map((op) => op.slug)).size, operations.length);
for (const op of operations) {
  const page = pages.get(`docs/${op.slug}/index.html`);
  assert.equal(page?.querySelectorAll('[role="tab"]').length, 3, op.operationId);
  assert(page.querySelector("[data-config]"), op.operationId);
}
assert(!errors.size, `Broken links:\n${[...errors].join("\n")}`);
console.log(`Checked ${operations.length} operations, public exports and local links.`);
