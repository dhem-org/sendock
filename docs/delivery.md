# API and delivery behavior

The [OpenAPI 3.1 document](openapi.json) describes the standalone `/v1` base. Replace it with the host mount point when embedded.

The [dashboard](dashboard.md) sends a single-recipient text test through the same core acceptance, outbox, worker and provider path using the current member's grant. The Emails dashboard lists organization-wide submissions and their recipient timelines under `emails:read`; neither history nor detail responses contain bodies. The sending key created during onboarding is for application code, not dashboard authentication. The separate account SMTP relay handles verification, recovery and invitations, not transactional email or its events.

## POST /v1/emails

The default `classification` is `transactional`. For newsletters and promotions use [marketing](marketing.md) instead, with `marketing:send` and explicit opt-in. Never label marketing as transactional.

Use `Authorization: Bearer <key>` with `emails:send` and an uncompressed JSON body (maximum 256 KiB). Supply `from`, `to`, `subject` and at least one of `text` or `html`. Use plain email addresses, not display names. The sender must match an enabled, [verified domain](domains.md) in the authenticated organization and any key restriction. Additional configured provider records must pass. Use the ASCII IDNA form of internationalized names.

- `to` accepts one address or 1–50 distinct addresses, compared case-insensitively. Each gets an independent provider call and message; recipients don't see one another.
- Subject: 1–255 characters without CR/LF. Text and HTML: up to 100,000 characters each. No extra fields, attachments or arbitrary headers.
- Send an `Idempotency-Key` for every logical submission, including network retries. Use 1–128 letters, digits, underscores, dots, colons or hyphens. Omitting it creates a new email on every request.
- [Sending policies](usage.md) can return 403 for suspension, sandbox or host restrictions and 429 with `Retry-After` seconds for throttling or exhausted quotas. Request throttles also apply to reads and retries. Quotas apply only to new unsuppressed recipients. An `unknown` handoff still consumes quota, even though it is not yet billable.
- A key belongs to an organization, not an API key or mount. Identical replays return the same `202 { "id": "…" }`; changing content or recipient order returns 409. One address and a one-element array are equivalent. Idempotency records do not expire in this version. Replays still require valid send authority and any domain restriction must match the original registration. An identical replay after disable or deletion returns the original ID, not a new send.

## GET /v1/emails/:id

Use a bearer key with `emails:read`. The response includes `id`, `from`, `subject`, `createdAt`, `status` and ordered `recipients` with `id`, `address`, `status`, `attempts`, `updatedAt`, normalized `reason` and provider `messageId` (nullable). It omits message bodies. A different organization's ID returns 404.

Errors use `{"error":{"code":"invalid_request"}}`. Expect 400 for invalid input, 401 for missing/invalid/expired/revoked credentials, 403 for disallowed operations or senders, 404 for missing emails, 409 for a conflicting key, 413 for oversized JSON and 500 for internal errors. On a lost response or 500, retry only with the same idempotency key.

## GET /v1/emails/:id/events

Use `emails:read` and pass `limit` (1–100, default 20) and an optional event UUID `after`. Follow `nextCursor` until null. A foreign email or cursor outside this email returns 404. Results are in ascending database sequence order, not provider timestamp order or a snapshot. Refresh from the start when investigating concurrent activity.

Each entry has an opaque ID, `recipientId`, `attempt` (0 before dispatch), `status`, `reason`, `messageId`, `source` (sendock or provider), `occurredAt` (provider time where available) and `recordedAt`. Join to the recipient by ID. No raw diagnostics, private attempt tags, content or headers. History is append-only until [operator-configured expiry](operations.md#retention); the last row is **not** necessarily the current state.

## Follow a submission

1. PostgreSQL commits the email, recipients, initial events, [usage reservations](usage.md), subscribed [webhook work](webhooks.md), optional idempotency row and one outbox row per unsuppressed recipient together. The API returns before delivery.
2. The worker leases up to 100 due rows at a time and relays only recipient IDs to BullMQ. A lease expires after 10 seconds, so a crash or Redis loss before claim cannot discard accepted work. Redis is not the source of truth.
3. A consumer locks the outbox row and checks its due time. It rechecks the exact registration, organization, generation and provider eligibility under a shared domain lock, then rechecks organization state and generation, sandbox and injected host rules, and suppressions. A policy denial fails queued work with `policy_ineligible` before handoff. It commits `submitting`, a random attempt UUID and incremented attempts **before** calling the provider outside the transaction. Concurrent or stale jobs cannot repeat an active attempt.
4. The worker records each outcome and event together, deleting the outbox row or scheduling a safe retry. SMTP 4xx, DNS failures, refused connections and explicit SES throttling can defer; delays are 5, 10 and 20 seconds. The fourth temporary failure or an explicit SMTP 5xx is terminal `failed`. SES HTTP 5xx is ambiguous, not a safe refusal.
5. `submitted` means provider acceptance only. A lost reply, unexpected provider exception or expired two-minute handoff is `unknown`, never automatically resent. A crash before the provider call can also leave this state. Neither provider guarantees exactly-once delivery.

An email with uniform recipient states shows that state (including any feedback below). Mixed pending outcomes show `processing`; mixed terminal outcomes show `partial`. Always inspect individual recipients.

## Interpreting SES feedback

[SES](ses.md) tags each handoff with its committed attempt UUID. The worker validates the private SNS → SQS source, destination and tags. It locks the outbox before the recipient, derives ownership from the email, checks or binds the provider message ID, deduplicates by SES evidence, and commits history, state, outbox retirement and any suppression **before** deleting the queue message. A delivery can arrive before the API result or reconcile an expired `unknown`. A late response cannot reopen a retry. Both a local submission and provider Send event can legitimately appear.

| State / reason                | What to check                                                                                                                            |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `submitted`                   | Provider accepted responsibility. Wait for events; check the pipeline if absent.                                                         |
| `deferred` / `provider_delay` | SES is still trying. Sendock does **not** requeue it. Local `throttled` or `temporary_failure` instead indicates a safe scheduled retry. |
| `delivered`                   | Recipient server accepted it. Check spam filtering, rules or quarantine; this is not evidence of inbox placement.                        |
| `bounced`                     | `hard_bounce` creates a block. `soft_bounce` or `undetermined_bounce` ends this delivery without a block.                                |
| `complained`                  | Complaint reported; stop sending. A positive not-spam correction is recorded as submission evidence only, not automatic reinstatement.   |
| `rejected` / `failed`         | Review content, configuration, domain state or retry exhaustion. An SMTP 5xx alone does not prove an invalid mailbox.                    |
| `suppressed`                  | Local block, or `provider_suppressed` by SES. These lists are independent.                                                               |

Current state favors stronger evidence regardless of arrival order: complaint, bounce, suppression, rejection, failure, delivery, provider delay, submission. A late Send or Delay cannot erase a bounce. Distinct events remain readable until expiry. SMTP provides no asynchronous feedback.

## Suppressions

The bearer grant `suppressions:manage` permits list, manual addition and removal **within one organization**. Using the [admin helper](api-keys.md#use-the-api):

```sh
block=$(admin -H 'Content-Type: application/json' -d '{"address":"reader@example.test"}' "$BASE/suppressions")
admin "$BASE/suppressions?limit=20"
# Optional exact address and reason (manual, hard_bounce or complaint), including removed entries
admin -G --data-urlencode 'address=reader@example.test' --data-urlencode 'reason=manual' "$BASE/suppressions"
# Only after investigating and confirming permission to resume:
admin -X DELETE "$BASE/suppressions/$(printf '%s' "$block" | jq -er .id)"
```

POST returns 201, duplicate active manual block 409. GET includes retired entries in ascending UUID order; use `after=nextCursor` and the same limits as events. Each block records reason, creation/removal times, originating recipient for automatic blocks and acting key IDs where available (host sessions can lack a key). DELETE retires one active ID (204; absent, foreign or already retired: 404). It never deletes history, resumes old messages or edits SES. Multiple reasons may coexist; **any** active block prevents sending. Remove complaint blocks only after verifying renewed consent.

Comparison is case-insensitive over the entire address, without alias stripping. Even an all-blocked request returns 202 and a readable ID; blocked recipients start at `suppressed`, zero attempts, no outbox. Unblocked recipients proceed independently. A new block committed before dispatch also stops queued mail. A committed handoff is already in flight and cannot be recalled. Redis holds no address list. There is no installation-wide customer-visible block list.

## Domain changes and handoff

Acceptance stores a registration ID and generation. Disabling, suspending, deleting or losing eligibility invalidates prior queued work. At the next due claim, ineligible accepted or deferred recipients transition to terminal `failed` with an event, no extra attempt and no provider call. Re-enabling or re-registering does not resurrect them. Historical reads and idempotency survive. A committed handoff is already in flight: a later domain change cannot retract it, and recovery still records `unknown` rather than assuming non-delivery. Key expiry and revocation guard requests, not previously accepted work.

## Troubleshooting

- Stuck at `accepted`: check the worker, shared database, Redis and `docker compose logs worker`. The server's `/health` is a liveness check, not proof of delivery.
- `unknown`: review the recipient's events and the provider's records. For SMTP the Message-ID is `<recipient-uuid@sender-domain>`. Do not replay the whole email or fabricate a successful outcome. Reconcile externally before considering a new submission for a confirmed unsent recipient. SES can reconcile via authenticated evidence; no customer endpoint can assert a delivery.
- Local investigation with the Compose database: substitute the organization and email UUIDs using psql variables. Avoid printing addresses, bodies or secrets.

```sql
SELECT r.id, e.attempt, e.status, e.created_at
FROM sendock.emails m
JOIN sendock.recipients r ON r.email_id = m.id
JOIN sendock.events e ON e.recipient_id = r.id
WHERE m.organization_id = :'org_id' AND m.id = :'email_id'
ORDER BY r.position, e.id;
```

[Retention](operations.md#retention) is off by default. After content expiry the subject reads `[expired]` and the bodies are gone. Timeline expiry can leave an empty page or make old cursors return 404; restart pagination. The current recipient projection, idempotency, suppressions and accounting survive. Treat PostgreSQL, backups and Mailpit as sensitive. There is no inbox telemetry.
