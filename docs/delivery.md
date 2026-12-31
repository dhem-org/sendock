# API and delivery behavior

The [OpenAPI 3.1 document](openapi.json) describes the standalone `/v1` base. Replace it with the host mount point when embedded.

## POST /v1/emails

Use `Authorization: Bearer <key>` with `emails:send` and an uncompressed JSON body (maximum 256 KiB). Supply `from`, `to`, `subject` and at least one of `text` or `html`. Use plain email addresses, not display names. The sender must match an enabled, [verified domain](domains.md) in the authenticated organization and any key restriction. Additional configured provider records must pass. Use the ASCII IDNA form of internationalized names.

- `to` accepts one address or 1–50 distinct addresses, compared case-insensitively. Each gets an independent SMTP envelope and message; recipients don't see one another.
- Subject: 1–255 characters without CR/LF. Text and HTML: up to 100,000 characters each. No extra fields, attachments or arbitrary headers.
- Send an `Idempotency-Key` for every logical submission, including network retries. Use 1–128 letters, digits, underscores, dots, colons or hyphens. Omitting it creates a new email on every request.
- A key belongs to an organization, not an API key or mount. Identical replays return the same `202 { "id": "…" }`; changing content or recipient order returns 409. One address and a one-element array are equivalent. Idempotency records do not expire in this version. Replays still require valid send authority and any domain restriction must match the original registration. An identical replay after disable or deletion returns the original ID, not a new send.

## GET /v1/emails/:id

Use a bearer key with `emails:read`. The response includes `id`, `from`, `subject`, `createdAt`, `status` and ordered `recipients` with `address`, `status` and `attempts`. It omits message bodies. A different organization's ID returns 404.

Errors use `{"error":{"code":"invalid_request"}}`. Expect 400 for invalid input, 401 for missing/invalid/expired/revoked credentials, 403 for disallowed operations or senders, 404 for missing emails, 409 for a conflicting key, 413 for oversized JSON and 500 for internal errors. On a lost response or 500, retry only with the same idempotency key.

## Follow a submission

1. PostgreSQL commits the email, recipients, acceptance events, optional idempotency row and one outbox row per recipient together. The API returns before SMTP.
2. The worker leases up to 100 due rows at a time and relays only recipient IDs to BullMQ. A lease expires after 10 seconds, so a crash or Redis loss before claim cannot discard accepted work. Redis is not the source of truth.
3. A consumer locks the outbox row and checks its due time. It rechecks the exact registration, organization, generation and sending eligibility under a shared domain lock. It commits `submitting` and increments attempts **before** calling SMTP outside the transaction. Concurrent or stale jobs cannot repeat an active attempt.
4. The worker records each outcome and event together, deleting the outbox row or scheduling a safe retry. SMTP 4xx, DNS failures and refused connections can defer; delays are 5, 10 and 20 seconds. The fourth temporary failure or an explicit 5xx is terminal `failed`.
5. `submitted` means SMTP acceptance only. A lost reply, unexpected provider exception or expired two-minute handoff is `unknown`, never automatically resent. A crash before the SMTP call can also leave this state. SMTP alone cannot guarantee exactly-once delivery.

An email with uniform recipient states shows that state (`accepted`, `submitting`, `deferred`, `submitted`, `failed` or `unknown`). Mixed pending outcomes show `processing`; mixed terminal outcomes show `partial`. Always inspect individual recipients.

## Domain changes and handoff

Acceptance stores a registration ID and generation. Disabling, suspending, deleting or losing eligibility invalidates prior queued work. At the next due claim, ineligible accepted or deferred recipients transition to terminal `failed` with an event, no extra attempt and no SMTP call. Re-enabling or re-registering does not resurrect them. Historical reads and idempotency survive. A committed handoff is already in flight: a later domain change cannot retract it, and recovery still records `unknown` rather than assuming non-delivery. Key expiry and revocation guard requests, not previously accepted work.

## Troubleshooting

- Stuck at `accepted`: check the worker, shared database, Redis and `docker compose logs worker`. The server's `/health` is a liveness check, not proof of delivery.
- `unknown`: review the recipient's events and the SMTP server's records. The Message-ID is `<recipient-uuid@sender-domain>`. Do not replay the whole email or fabricate a successful outcome. Reconcile externally before considering a new submission for a confirmed unsent recipient. There is no automatic reconciliation API.
- Local investigation with the Compose database: substitute the organization and email UUIDs using psql variables. Avoid printing addresses, bodies or secrets.

```sql
SELECT r.id, e.attempt, e.status, e.created_at
FROM sendock.emails m
JOIN sendock.recipients r ON r.email_id = m.id
JOIN sendock.events e ON e.recipient_id = r.id
WHERE m.organization_id = :'org_id' AND m.id = :'email_id'
ORDER BY r.position, e.id;
```

Message content and history persist in PostgreSQL without automatic expiry. Treat the database and Mailpit as sensitive. There is no production retention policy, abuse control, bounce processing or inbox telemetry in this slice.
