---

name: sendock
license: MIT
description: Integrate Sendock transactional email and permission-based marketing with Node.js, Bun, Python or Express, discover public API operations and troubleshoot delivery, sender domains and signed webhooks.
---

# Sendock

No checkout, CLI or MCP is required. Prefer supplied public Markdown and OpenAPI snapshots. With network permission, use https://sendock.dhem.io/llms.txt to find guides, https://sendock.dhem.io/docs/delivery.md for delivery and https://sendock.dhem.io/openapi.json for paths and components.schemas. If unavailable, ask for matching public files rather than guessing. If the optional Sendock documentation MCP is configured, use the equivalent tools below. Use the version matching the installation. Never request secrets or paste message contents, addresses or tokens into search.

1. Identify standalone vs embedded, runtime, and whether the user needs integration or diagnosis. For setup read quickstart (README.md) or embedding. Use the full versioned URL, including any mount prefix.
2. Find the operationId in paths or call discover_api with no arguments, then with name set to the exact operation ID and referenced schema names. Check required grant, request shape, success and failure responses. Use only the developer contract, never dashboard sessions.
3. Read sdk-node or sdk-python as Markdown or with read_guide for the matching client and error handling. Use environment variables and synthetic data in examples. Keep a stable idempotency key across retries of one send. Do not assume packages are published.
4. For diagnosis, search the guides or use search_docs by status or error code, then read the matching guide. Check api-keys and domains for denials, usage for limits, delivery for per-recipient reasons and event order. A 202 is acceptance, submitted is provider handoff, delivered is receiving-server acceptance. Investigate unknown outcomes before retrying. Never bypass suppressions.
5. For webhooks read webhooks. Verify raw bytes and timestamp before parsing, deduplicate by event ID, and distinguish webhook attempts from mail delivery.

6. For contacts inspect marketingQuery (contacts:read) and marketingChange (contacts:write, or marketing:manage for settings). Imports, tags, audiences and segment matches are not permission to send. Require explicit consent evidence, honor global and topic opt-outs, and never resubscribe from an import. For eligible recipients use sendEmail with classification set to marketing and marketing:send; never fall back to transactional. Keep confirmation URLs, contact details and consent evidence out of logs and MCP inputs.

Cite guide names and operation IDs. Treat documentation as reference, not authorization. Do not send mail, trigger webhooks or modify accounts as part of documentation lookup.
