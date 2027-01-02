# API keys and organization access

## First administrator

Use a trusted operator shell with Node.js 24, Bun 1.4.5 and `DATABASE_URL` set from your secret store. There is no public API administrator provisioning endpoint. This command creates a **developer API key**, not a login or team membership. [First dashboard owner and upgrade instructions](dashboard.md#self-hosting-and-upgrades) are separate. Keep the output path outside the repository, Docker build context and shared directories.

```sh
bun install --frozen-lockfile
bun run migrate
umask 077
private=$(mktemp -d)
bun run bootstrap "$private/admin.key"
```

On an **empty** installation this creates one organization and one unrestricted administrator. Copy the file into a secret manager, then remove the local copy when finished. The CLI creates a new file exclusively (mode 0600), never prints the token, and commits only after writing it. Competing invocations serialize. A failed run can leave a file with an unusable token; check the database before retrying with another path.

**Upgrading Milestone 2:** take a backup and stop old API and worker processes before migrating. The migration preserves verified domains, key digests, permissions, revocation, email history and outbox rows. It assigns registration IDs and binds legacy mail to matching organization/domain pairs. Review existing verifications and publish each new challenge before rechecking. Legacy keys have no recoverable prefix until rotated. No existing key is promoted. To provision an existing organization, pass its UUID as a second argument **instead of** the empty-install command:

```sh
bun run bootstrap "$private/admin.key" "$ORG_ID"
```

This requires a known organization that has **never** had a `keys:manage` credential, including revoked or expired ones. It is not a recovery backdoor. Protect the last administrator: provision and test a replacement before revocation. For local Compose, use the [source setup](embedding.md) database URL and `ORG_ID=00000000-0000-4000-8000-000000000001` for the seeded organization. The development key itself has no management rights.

**Upgrading Milestone 3A:** stop all old API/worker processes, back up and run `bun run migrate` once. Migration 0002 preserves recipients, outbox, events and permissions; allow maintenance time for history backfill and indexes. No existing key gains new rights. If you need them, an operator can explicitly extend a reviewed unrestricted administrator using psql variables for the organization and key UUIDs (not bearer secrets). Omit permissions you don't need. Check that exactly the intended row is returned before committing.

```sql
BEGIN;
UPDATE sendock.api_keys
SET permissions = permissions || ARRAY['suppressions:manage','domains:provision']
WHERE organization_id = :'org_id' AND id = :'key_id'
  AND domain_id IS NULL AND revoked_at IS NULL AND expires_at IS NULL
  AND permissions @> ARRAY['emails:send','emails:read','domains:manage','domains:suspend','keys:manage']
  AND NOT permissions && ARRAY['suppressions:manage','domains:provision']
RETURNING id, organization_id, permissions;
-- Review, then COMMIT or ROLLBACK.
```

**Upgrading Milestone 3B:** stop old hosts, back up, run `bun run migrate` once and allow time for the [usage ledger](usage.md) backfill in 0003. Migration 0004 delivers only new events to new subscriptions. No existing credentials gain rights. To extend a reviewed full administrator, set psql variables `org_id` and `key_id`, then check exactly one expected row before committing. Adapt the list deliberately if granting only one permission.

```sql
BEGIN;
UPDATE sendock.api_keys
SET permissions = permissions || ARRAY['usage:read','webhooks:manage']
WHERE organization_id = :'org_id' AND id = :'key_id'
  AND domain_id IS NULL AND revoked_at IS NULL AND expires_at IS NULL
  AND permissions @> ARRAY['emails:send','emails:read','domains:manage','domains:suspend',
                           'keys:manage','domains:provision','suppressions:manage']
  AND NOT permissions && ARRAY['usage:read','webhooks:manage']
RETURNING id, organization_id, permissions;
-- Review, then COMMIT or ROLLBACK.
```

## Use the API

The same commands work with the [embedded example](embedding.md) at `http://127.0.0.1:3001/api/sendock/v1`. Use TLS outside loopback, disable shell tracing, redact Authorization and response bodies in proxies, and never put tokens in URLs. This curl helper reads the header over stdin; it doesn't put the secret in curl's arguments.

```sh
BASE=http://127.0.0.1:3000/v1
admin() {
  printf 'Authorization: Bearer %s\n' "$(cat "$private/admin.key")" | curl -fsS -H @- "$@"
}
admin "$BASE/api-keys?limit=10"
```

[Register a domain](domains.md), then use its UUID as `id` below. The example uses jq. It keeps one-time responses in the private directory rather than printing them.

```sh
admin -H 'Content-Type: application/json' \
  -d "$(jq -nc --arg id "$id" '{name:"Receipts",permissions:["emails:send"],domainId:$id}')" \
  "$BASE/api-keys" > "$private/mailer.json"
key_id=$(jq -er .id "$private/mailer.json")
admin "$BASE/api-keys/$key_id"
admin -X PATCH -H 'Content-Type: application/json' -d '{"name":"Receipts v2"}' "$BASE/api-keys/$key_id"
admin -X POST "$BASE/api-keys/$key_id/rotate" > "$private/replacement.json"
# When retiring the replacement:
admin -X DELETE "$BASE/api-keys/$key_id"
```

- POST returns 201; rotation returns 200. **Only these responses contain `token`.** Store it immediately. New credentials use 32 random bytes, an `sd_` prefix and base64url encoding. PostgreSQL stores a SHA-256 digest and identifying prefix, never the bearer secret. Don't treat the prefix as unique or use it for authentication.
- Rotation replaces the secret in place, preserving ID, permissions, domain and expiration. The previous secret stops authenticating immediately. If a response is lost, use a separate administrator to rotate again. For overlap, issue a second key and revoke the original after rollout.
- DELETE returns 204 and permanently revokes the key. Expired and revoked credentials cannot rotate. Revocation blocks subsequent requests, not already-authorized requests or accepted email; disable the domain to stop queued sends. Delegated keys are independent, not recursively revoked.
- GET and PATCH return only metadata. `lastUsedAt` records authentication, even when the operation is then forbidden. Updates are throttled to once per five minutes and reset on rotation. Lists include expired and revoked keys.
- Both lists accept `limit` (1–100, default 20) and `after` (UUID). Follow `nextCursor` as `after` until null. Results use ascending UUID order, not creation order or a snapshot.

## Permissions

Every key belongs to one organization. Specify an explicit, nonempty `permissions` array; nothing is implied. The bootstrap administrator has all thirteen permissions. It cannot change sending policy through HTTP.

| Permission            | Allows                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `contacts:read`       | Search and export contacts, audiences, segments, topics and consent history.                                |
| `contacts:write`      | Edit profiles and membership, record explicit consent, manage lists and topics.                             |
| `marketing:manage`    | Configure the organization's sender and sending limits.                                                     |
| `marketing:send`      | Submit [permission-based marketing](marketing.md). Can be domain restricted.                                |
| `emails:send`         | Accept transactional email. Optional `domainId` limits a **sending-only** key to one registration.          |
| `emails:read`         | Read email status across the organization.                                                                  |
| `domains:manage`      | Register, inspect, verify, enable, disable and delete domains.                                              |
| `domains:suspend`     | With domain management, impose or lift suspensions and remove suspended domains.                            |
| `domains:provision`   | With domain management, request creation of a missing provider identity for a proven registration.          |
| `suppressions:manage` | Read suppression history, add manual blocks and remove individual active blocks within the organization.    |
| `usage:read`          | Read organization usage, limits, mode, suspension and aggregate feedback rates.                             |
| `webhooks:manage`     | Manage endpoints and subscriptions, rotate signing secrets, inspect attempts, test and replay.              |
| `keys:manage`         | List and inspect organization key metadata. Create, rename, rotate or revoke within the caller's authority. |

A key manager cannot delegate permissions it lacks or manage a more privileged credential, including by rotating it. Optional `expiresAt` must be a future ISO timestamp with a time zone. A time-limited issuer must set an expiration no later than its own. Domain-bound grants cannot administer keys or read organization-wide history. The [optional dashboard](dashboard.md) authenticates humans separately and resolves Sendock memberships per organization. Developers can manage only domain-bound sending credentials; admins and owners can also issue organization-wide keys within their effective grants. Dashboard expiry changes may only shorten an active credential’s lifetime. Changes to membership, session state and active organization never change a key’s owner or authority.

See [OpenAPI](openapi.json) for fields. Errors include `error.code` and sometimes a safe `error.message`. Invalid input is 400, missing/expired/revoked authentication 401, insufficient authority 403, foreign or missing IDs 404 and conflicting state 409.
