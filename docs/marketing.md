# Contacts and permission-based marketing

Only send to people who asked for this specific mail. No purchased lists, scraped addresses or cold outreach. A profile, audience membership, or previous transaction is **not** permission. Campaigns, scheduling, automation and visual editing are outside this release.

## Upgrade and setup

Back up the database, drain and stop API and worker processes, and review migrations `0010_contacts.sql` and `0011_marketing.sql`. Apply with `bun run migrate` against the direct endpoint after approval. Upgrade both processes together (native package 0.4.0). Existing emails and outbox rows remain transactional. Existing developer keys gain no permissions. Owners and admins can issue scoped keys; see [API keys](api-keys.md). Do not enable marketing until the [delivery runtime](marketing-runtime.md), sender verification, aligned DKIM, opt-out endpoint, feedback and abuse monitoring have been checked. Keep token paths out of logs and analytics.

For a local, disposable Mailpit exercise set `SENDOCK_MARKETING_URL=http://127.0.0.1:3000/v1/marketing/public` before starting the development stack. Adjust for the actual API port. Leave it unset to disable dispatch. In **Contacts**, configure a verified sender under **Marketing settings**. Embedders mount the same Express adapter before other parsers and pass a trusted `marketingUrl` to `postgresDatabase` on the API and worker. Never derive it from request headers.

## Profiles, imports and export

Use **Contacts** for search, profile changes, deletion, audience membership and CSV transfer. UTF-8 CSV must include `email`. Optional headers are `firstName`, `lastName`, `tags` (JSON string array), `properties` and `metadata` (JSON objects with string, number or boolean values). Exported `status` and `createdAt` are ignored on input. Use quoted CSV cells for JSON, escaping each quote twice. Review skipped rows and download errors before leaving the dialog. Split files over 10 MB. Batches commit separately: after an interruption, reimporting upserts by canonical address without changing consent. Protect exports as personal data.

```csv
email,firstName,tags,properties
reader@example.test,Ada,"[""beta""]","{""visits"":3}"
```

Use `POST /v1/marketing/change` with `contacts:write` for mutations, except `settings` requires `marketing:manage`. Send uncompressed JSON under 256 KiB. Upsert batches accept 1–200 profiles, merge duplicate emails case-insensitively and replace only supplied fields. Use `requestId` (a fresh UUID for each logical command) to retry an identical change safely. Reuse with different input conflicts. Receipts do not retain profiles or confirmation links; after a replay read the resource again or explicitly request a fresh confirmation.

```json
{
  "action": "upsert",
  "contacts": [
    {
      "email": "reader@example.test",
      "firstName": "Ada",
      "tags": ["beta"],
      "properties": { "visits": 3, "active": true }
    }
  ]
}
```

Use `POST /v1/marketing/query` with `contacts:read`. `overview` returns settings, audiences with counts, topics and saved segments. `detail` takes a contact `id` and includes consent history. `list` supports `search`, `sort` (`email` or `createdAt`), `direction`, `limit` (up to 200) and the previous page's `cursor`. Keep filters and order unchanged. This is a live collection, not a snapshot.

## Audiences and segments

Create a static list with `{"action":"audience","name":"Beta"}`. Apply `membership` with its `audienceId`, contact `ids` and `member` boolean. A contact can belong to multiple lists. A dynamic segment stores a filter rather than copying contacts. Save with `action: segment`, `name` and `filter`, or preview the same filter with `list`:

```json
{
  "action": "list",
  "filter": {
    "join": "and",
    "groups": [
      { "join": "and", "conditions": [{ "field": "status", "value": "subscribed" }] },
      {
        "join": "or",
        "conditions": [
          { "field": "tag", "value": "beta" },
          { "field": "property", "key": "visits", "op": "gt", "value": 2 }
        ]
      }
    ]
  }
}
```

Each level accepts `and` or `or`, with up to ten groups of ten conditions. Comparisons preserve property types. Other fields include `email`, `firstName`, `lastName`, `audience` (UUID) and `createdAt` (UTC timestamp). See the [contract](openapi.json) and [CLI examples](cli.md).

## Consent and unsubscribe

New profiles are pending. Record permission only after an explicit request. A `consent` change needs a contact `id`, `status`, `source` and `evidence` (a minimal reference to the affirmative action, not a secret). For double opt-in use `pending` and privately deliver the returned `confirmationUrl` **only to the requester** through your verified opt-in flow. Sendock does not automatically send a confirmation message. GET does not confirm; the person must submit the form within 48 hours. A new confirmation supersedes the previous one. Direct `subscribed` attests that you already hold affirmative consent. Use `unsubscribed` to withdraw permission. A `topicId` scopes a choice to one topic; sending on a topic requires both global and topic opt-in.

Each marketing delivery includes a recipient-specific preference link and one-click unsubscribe headers. A GET opens the preference page without changing anything. POST `List-Unsubscribe=One-Click` as form data withdraws global marketing permission. A topic selection alone cannot reverse that decision. Require fresh affirmative evidence for resubscription. Deleting a profile removes membership, preferences, history and tokens; a tenant-specific address digest preserves global opt-out. Existing delivery records, applicable safety suppressions and ledger facts remain separate. Apply your retention policy and protect digests as pseudonymous data.

## Delivery and quota

Use `POST /v1/emails` with `classification: marketing`, `marketing:send`, the configured sender and optionally `topicId`. Keep using an `Idempotency-Key` for submissions. Missing consent rejects the request. At dispatch the worker checks current permission, generations, sender, safety blocks and host controls. Never retry a denied promotion as transactional. Transactional receipts use `emails:send` and are unaffected by marketing opt-outs; complaints, hard bounces and safety blocks still apply. No content classifier infers purpose: separate credentials and audit callers.

The [operator policy](usage.md) may include `"marketing":{"enabled":true,"monthly":800,"reservation":200,"reputation":{"minimum":100,"days":30,"complaintRate":0.001}}`. With `monthly: 1000` at the top level, marketing can consume at most 800 recipients, leaving 200 available to transactional traffic. A reservation needs a finite shared allowance. Organization settings may lower capacity, not raise the operator ceiling. Marketing reputation compares marketing-only facts at acceptance and claim; the existing organization-wide safety policy still applies. Both lanes use the same atomic ledger. Unknown handoffs consume quota until reconciled. Host restrictions are additional, not required for standalone use.
