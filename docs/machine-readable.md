# Machine-readable documentation

Choose the smallest public export that answers your question. These paths are relative to the documentation site, not the email API. No API key is needed.

| Export                             | Use it for                                                                   |
| ---------------------------------- | ---------------------------------------------------------------------------- |
| [llms.txt](/llms.txt)              | Find the Markdown URL for a guide or operation.                              |
| [Page Markdown](/docs/delivery.md) | Read one page. Replace the trailing slash on a documentation URL with `.md`. |
| [llms-full.txt](/llms-full.txt)    | Search the complete guides and reference offline.                            |
| [Public OpenAPI](openapi.json)     | Inspect operation IDs, grants, payloads and response schemas.                |

## Keep an offline copy

Download the index, full text and schema from the same build. Check that the index lists the guide you need and that the schema contains `sendEmail` under `paths`. Refresh all three when upgrading; remove the saved files to uninstall. If a URL returns HTML or a 404, check the site origin or request the files from your operator.

Before deployment, run `bun run docs:build` in a prepared checkout. Copy the files from `apps/docs/dist/` including `docs/` for individual Markdown pages. Use the generated exports, not the repository’s contributor index. The [MCP server](agents.md) packages the public guides and schema for local lookup; the [agent skill](skills.md) can use the files directly.
