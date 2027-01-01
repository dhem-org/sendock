import { readFileSync, writeFileSync } from "node:fs";
import { guides, publicGuide, publicMarkdown, source } from "../docs/scripts/catalog.mjs";

import { assertPublic } from "./public-data.mjs";

// Never copy the docs tree or follow links from the repository's agent index.
const entries = Object.values(guides)
  .flatMap(Object.keys)
  .filter(Boolean)
  .map((slug) => {
    const { title, markdown } = publicGuide(slug);
    return [slug, publicMarkdown(`docs/${slug}`, title, markdown, "https://sendock.dhem.io")];
  });
const files = {
  "guides.json": JSON.stringify(Object.fromEntries(entries)),
  "openapi.json": readFileSync(source, "utf8"),
};
for (const [name, text] of Object.entries(files)) {
  assertPublic(text);
  writeFileSync(new URL(`dist/${name}`, import.meta.url), text);
}
