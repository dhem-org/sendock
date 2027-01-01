# Sendock public docs

From the repository root, use Node.js 24 and Bun 1.4.5:

```sh
bun install --frozen-lockfile
bun run docs:dev                  # http://localhost:4321/docs/
bun run docs:build                # static site and verification
bun run --cwd apps/docs preview   # includes the production Pagefind index
bun run --cwd apps/docs test      # after build; Playwright Chromium or CHROMIUM_PATH
```

Restart development after changing a guide, generator or contract. Astro watches components and styles. Set `DOCS_ORIGIN` before building to change the canonical origin (default `https://sendock.dhem.io`). Serve `apps/docs/dist` at the origin root: guides live under `/docs/`, and assets, Pagefind and machine-readable files have root paths. The root redirect is a placeholder for a future homepage. No runtime server, account, Redis or mail provider is required.

## Authoring

- Keep the quickstart in the root README above **Development and reference**. Write guides in `docs/<slug>.md` with one initial H1, descriptive H2s, fenced examples with language names and sibling links such as `[Permissions](api-keys.md#permissions)`. Register each public guide under `guides` in `scripts/catalog.mjs`. Wrap repository-only blocks in `<!-- repo-only:start -->` and `<!-- repo-only:end -->`. Never put secrets in source material.
- `scripts/generate.mjs` projects those sources into Starlight and plain Markdown. `src/content/docs/` and `.generated/` are disposable; **do not edit them**. `src/components/` owns the masthead, page titles, overview and simulator. Keep interactive markup out of Markdown exports. In `agents.md` and `skills.md`, the H3s under **Choose your agent** become synced Starlight tabs. Keep labels and order aligned, followed by another H2. The same public guide catalog supplies the offline MCP snapshot (`bun run tools:check` after the site build).
- Edit API contracts in `packages/contracts`, run `bun run openapi`, and review the diff. The only reference input is `docs/openapi.json`, never the private UI schema. `catalog.mjs` groups operations; `reference.mjs` renders the contract's JSON models, parameters, responses and errors. New API groups, schema constructs or authentication schemes require reviewing these mappings.
- The spec has no examples. Maintain synthetic fixtures in `scripts/examples.mjs`; the build validates them against the JSON schemas and renders cURL, Node.js and Python from the same requests. Shape checks do not establish DNS ownership, grants, quotas or real delivery. The simulator has no key field or transport. It checks the edited JSON and returns a fixed example, never the user's data. Do not add persistence, analytics or live calls.

## Verification and exports

CI regenerates the contracts and checks for drift before building the site. The build verifies local links, anchors, repository file targets, search artifacts, operation coverage, Markdown and spec parity. It does not contact third-party links or local services mentioned in guides. Browser checks exercise search, tabs, copying, offline simulation and viewport widths. Biome only parses Astro frontmatter, so its unused-variable/import checks are scoped out for these templates.

`/llms.txt` indexes the public pages and `/llms-full.txt` combines them. Replace the terminal slash with `.md` for a single page, e.g. `/docs.md` or `/docs/reference/send-email.md`. `/openapi.json` is the unchanged public contract. The repository's `docs/llms.txt` is a separate contributor index, not a public build input.
