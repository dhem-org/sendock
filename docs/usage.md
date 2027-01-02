# Recipient accounting and sending controls

PostgreSQL is authoritative. A self-hosted organization starts in production mode without sending quotas, request limits, or automatic suspension. Production here means **no local destination allowlist**: it never bypasses domain checks, suppressions, the configured provider, or [SES sandbox and account limits](ses.md). No payments or cloud approval service are involved.

## Read usage

With `usage:read` and the [admin helper](api-keys.md#use-the-api):

```sh
admin "$BASE/usage?days=7"
admin "$BASE/usage/summary"
```

`days` is 1–90, default 30. Results include empty days, newest first. Summary contains `today`, `month` (calendar month to date), nullable limits, suspension, mode and reputation. **All counters follow the UTC day of intake**, not the time of feedback or the billing clock of an upstream provider. Late evidence revises that cohort. These are business records, not HTTP or worker metrics.

| Field                                               | Meaning per recipient                                                                                                                                                                                            |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accepted`                                          | All durable intake, including recipients suppressed immediately. An HTTP rejection or idempotent replay adds nothing.                                                                                            |
| `reserved`                                          | Eligible intake awaiting a definitive handoff, including safe retries.                                                                                                                                           |
| `unknown`                                           | Unresolved handoff. Still consumes quota, not billable. Never blindly resubmit.                                                                                                                                  |
| `submitted`                                         | Positive handoff or authenticated provider evidence, once even if both arrive.                                                                                                                                   |
| `suppressed`                                        | Local block at intake/claim or reported provider suppression. Releases quota.                                                                                                                                    |
| `failed`                                            | Definitive local submission failure/refusal, exhausted safe retries or lost eligibility. Releases quota.                                                                                                         |
| `billable`                                          | Submitted minus provider suppressions. A downstream bounce, complaint, rendering failure or rejection after provider acceptance is not a second submission or a refund. This is an accounting unit, not a price. |
| `delivered`, `bounced`, `hardBounced`, `complained` | Distinct recipients in each category. Categories can overlap; `hardBounced` is a subset of `bounced`. SMTP does not supply this feedback.                                                                        |

`reserved + unknown + billable = accepted − suppressed − failed` is quota consumption. Quotas reserve the unsuppressed portion of a request atomically, not a partial prefix. All-blocked intake can still return 202 at quota. Concurrent intake locks the organization before reading bounded daily counters. Lower limits affect new intake only. A calendar reset doesn't re-reserve yesterday's queue. A new suppression before claim, a terminal refusal, or late positive evidence settles against the original reservation. `unknown` can persist indefinitely with SMTP; investigate the handoff externally. Only trusted evidence can reconcile it automatically.

Migration 0003 walks existing history in order; plan maintenance time and disk space. Each new event appends facts keyed by `(recipient_id, category)` to `sendock.usage_ledger`, referencing its source `event_id`. Only newly inserted facts advance `usage_daily`, in the same transaction. `reconciled` offsets a prior `unknown`; `providerSuppressed` offsets a submission. [Retention](operations.md#retention) can remove timeline details, but keeps ledger source identities, category facts and daily totals. Do not delete history to correct a counter. To reconcile the projection for one organization, run this read-only check in psql; expect no rows. Investigate against the referenced events and restore/rebuild from the ledger under maintenance if discrepancies appear.

```sql
WITH facts AS (
  SELECT day, category, count(*) AS amount FROM sendock.usage_ledger
  WHERE organization_id = :'org_id' GROUP BY day, category
), counters AS (
  SELECT day, category, amount FROM sendock.usage_daily WHERE organization_id = :'org_id'
)
SELECT day, category, f.amount AS ledger, c.amount AS projection
FROM facts f FULL JOIN counters c USING (day, category)
WHERE f.amount IS DISTINCT FROM c.amount;
```

## Configure a policy

Trusted operator shell only, with `DATABASE_URL`, `ORG_ID` and a private directory as in [bootstrap](api-keys.md). An actor is a non-sensitive operator ID, not a bearer token. The following **replaces** the policy for a local example organization. Omitted options reset to defaults. Review before applying; the example limits are not recommendations or product tiers.

```sh
printf '%s\n' '{
  "mode":"sandbox", "allow":["reader@example.test"],
  "daily":100, "monthly":1000,
  "requests":{"requestsPerMinute":120,"burst":10},
  "perKey":{"requestsPerMinute":60,"burst":5},
  "webhookLimit":8
}' > "$private/policy.json"
bun run policy "$ORG_ID" operator-1 "$private/policy.json"
# During an incident, and only after review respectively:
bun run policy "$ORG_ID" operator-1 suspend
bun run policy "$ORG_ID" operator-1 restore
```

- `mode: "sandbox"` requires **every** recipient on the exact, case-insensitive allowlist (default empty); otherwise 403 `sandbox_restricted`. Approved messages **are sent**. Use Mailpit for no external delivery. A policy replacement never lifts a suspension. Suspension rejects new sends (403 `sending_suspended`) and invalidates accepted/deferred work via a generation bump even across restoration. Claim rechecks generation, current sandbox and optional [host rule](embedding.md). A committed provider handoff is already in flight. Reads, investigation, and otherwise authorized idempotent replays remain possible.
- Optional `marketing` policy adds a separate enable switch, recipient ceiling, transactional reservation and marketing-only reputation gate. [Setup and examples](marketing.md#delivery-and-quota). Marketing-specific limits and stored-contact caps may return 429 without a reset time.
- `daily` and `monthly` are nonnegative integer recipient quotas. `0` prohibits new unsuppressed reservations; omit to remove the limit. `429 quota_exceeded` gives `Retry-After` seconds to the relevant UTC reset. Reduce an oversized batch or change policy; waiting won't make a batch larger than the entire allowance fit.
- `requests` and `perKey` independently limit authenticated API operations, **not recipients**. PostgreSQL virtual arrival times enforce sustained requests/minute plus immediate `burst` capacity across processes. Key rotation preserves the key ID. Host sessions lacking a key ID share a session bucket per organization. Both scopes must admit a request; denial returns `429 rate_limited` and `Retry-After` seconds. Requests reaching authorization, including idempotent retries and subsequent validation failures, consume request capacity, never duplicate usage. Existing bucket debt decays with time. Protect unauthenticated traffic at the edge. These controls are not SES per-second dispatch pacing.
- `webhookLimit` bounds concurrently enabled endpoints (default 32), protecting transactional fan-out. Lowering it blocks new registrations and re-enabling until below the limit; it doesn't delete existing subscriptions.
- Operator actions and automatic suspensions are recorded with actor, timestamp and decision details in `sendock.policy_audit`. Review by `organization_id` and descending `id`. Treat details, including sandbox allowlists, as private. Queued denials have a `policy_ineligible` event. Request counters aren't a log of HTTP activity. Keep logs and monitoring external.

## Reputation

Start with visibility and manual review. Summary ratios are distinct hard bounces and complaints divided by submitted recipients in the last 30 UTC intake days including today (`null` for no submissions). Feedback may be late, incomplete or unavailable. These ratios **do not reproduce** provider metrics.

To opt into automatic suspension, include e.g. `"reputation":{"days":30,"minimum":5000,"hardBounceRate":0.05,"complaintRate":0.003}` in a complete policy. Window 1–90 days, default 30; minimum 100 or more submissions, default 1000. Thresholds are fractions in (0,1]; omit either to disable that signal. A new adverse fact or reaching the minimum sample triggers evaluation of the active cohort. Meeting either configured threshold suspends that organization and records rates and rule atomically. Duplicates do not retrigger. There is no background scan, instant retroactive suspension on configuration, or timed restoration. Investigate the source, remove abusive access, review suppressions, then explicitly restore. Further adverse feedback may suspend again.

- [AWS SES reputation](https://docs.aws.amazon.com/ses/latest/dg/monitor-sender-reputation.html) and [enforcement](https://docs.aws.amazon.com/ses/latest/dg/faqs-enforcement.html) use representative sending volumes. Aim well below 5% hard bounces and 0.1% complaints. Review upstream alarms separately; one organization can affect a shared account.
- [Google](https://support.google.com/a/answer/81126) advises keeping Postmaster Tools spam rates below 0.1% and avoiding 0.3% or more. [Yahoo](https://senders.yahooinc.com/best-practices/) requires below 0.3% and uses inbox delivery for its complaint denominator. Authenticate mail, maintain consent, suppress hard bounces and complaints, and investigate deterioration before thresholds are crossed. Do not equate an absent feedback loop with a clean reputation.
