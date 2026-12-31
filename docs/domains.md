# Sender domains

Register the **exact** domain after the From address's `@`. A verified parent never authorizes a subdomain, or vice versa. All operations require `domains:manage`. Use an [administrative key](api-keys.md) or the host's authorized dashboard mount.

## Onboard a sender

Use the `admin` curl helper in [API keys](api-keys.md). Replace the example with a DNS zone you control. Reserved `.test` names cannot be verified through public DNS. The local Mailpit seed is already verified; don't run public DNS checks on it.

```sh
registration=$(admin -H 'Content-Type: application/json' -d '{"name":"news.example.com"}' "$BASE/domains")
id=$(printf '%s' "$registration" | jq -er .id)
printf '%s' "$registration" | jq .challenge
```

1. `POST /domains` returns 201, a UUID and a unique TXT challenge. Sendock trims outer whitespace, converts IDNs to lowercase IDNA ASCII and removes one trailing dot. No URLs, wildcards, IP addresses, single labels or ports. Labels are at most 63 ASCII bytes; leave room for `_sendock.` (244 bytes maximum for the domain). Use the returned ASCII form in email addresses.
2. Publish **exactly** the returned `challenge.expected` at `challenge.name`, e.g. `_sendock.news.example.com`. A DNS editor that appends `example.com` needs just `_sendock.news`. Use one TXT value, not separate TXT records for fragments. Keep unrelated records. Leave the proof published for future checks.
3. Check after propagation, and again after changing DNS:

```sh
admin -X POST "$BASE/domains/$id/verify" | jq '{domain,ownership,provider}'
admin "$BASE/domains/$id"
admin "$BASE/domains?limit=20"
```

**200 means the check completed, not that it passed.** Inspect `ownership.status`, `expected`, `actual` (one string per record) and `message`. The returned `domain` is the persisted state. Re-verification is explicit, not scheduled. DNS is never queried inside an acceptance or worker transaction.

| Result              | Effect and next step                                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `match`             | One whole TXT value matches. Ownership becomes verified; `verifiedAt` updates.                                                           |
| `missing`           | No data or name not found. Publish the record and check the zone suffix.                                                                 |
| `incorrect`         | Other values exist but not this challenge. Check for a stale registration or editing the wrong zone.                                     |
| `temporary_failure` | Timeout, SERVFAIL or another resolver error. Retry later. Previously established ownership is retained; pending ownership stays pending. |

Missing or incorrect proof returns ownership to pending, invalidates queued work and releases the verified claim. A pending registration does not reserve a name. Only one organization can hold a verified name, including when disabled or suspended. A competing claim or duplicate registration within your organization returns 409 `domain_conflict`. Coordinate release by the current owner. Concurrent changes can cause 409 `state_conflict`; reload before retrying. Deleting and registering again issues a fresh challenge and UUID.

## Control sending

```sh
admin -X PATCH -H 'Content-Type: application/json' -d '{"state":"disabled"}' "$BASE/domains/$id"
# Use "enabled" to restore, or "suspended" for an administrative hold.
# Remove the registration permanently:
admin -X DELETE "$BASE/domains/$id"
```

New registrations are enabled but **pending**. Enabling doesn't verify ownership. Verification never lifts a hold. Entering suspension, leaving it or deleting a suspended registration additionally requires `domains:suspend`. Deletion hides the registration, releases the name and preserves historical email data. Restricted keys do not follow the name to another registration. Disable, suspension and deletion invalidate outstanding work even if restored before the next worker poll. [Handoff semantics](delivery.md) explain the in-flight boundary.

## Ownership is not deliverability

Sendock's TXT record proves domain control, not DKIM signing, SPF alignment, provider approval or inbox delivery. With generic SMTP, `providerReady: null` means there are no additional Sendock-managed DNS checks. Hosts can supply [provider DNS requirements](embedding.md). Each result in `provider` is independent of ownership. All required records must match for `providerReady: true`. A failed provider check, including a timeout, blocks sending and invalidates queued mail; recheck to restore readiness. Use the same policy on all hosts.

With [Amazon SES](ses.md), verify the TXT challenge first. Verification reads the regional identity only after matching proof. If missing, use `POST /domains/{id}/provision` with additional `domains:provision` authority. Inspect `providerMessage`, publish the returned Easy DKIM and optional custom MAIL FROM records and repeat `/verify`. Removing a registration never removes an AWS identity. Sending and dispatch require a matching provider policy and persisted readiness, not live AWS lookups.

For SMTP configure signing, return-path and alignment with your delivery service separately. **Don't weaken an existing DMARC policy. Never publish a second SPF policy at the same name.** Prefer a dedicated, unused return-path subdomain where supported. Review an existing SPF policy and lookup limits with its owner before changing it. Never replace root MX records to enable outbound mail.

Further reading: [Resend's domain setup and status checks](https://resend.com/docs/dashboard/domains/introduction), [SES identities](https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html) and [custom MAIL FROM](https://docs.aws.amazon.com/ses/latest/dg/mail-from.html), [Postmark verification](https://postmarkapp.com/support/article/1046-how-do-i-verify-a-domain) and [RFC 7208 §3.2](https://datatracker.ietf.org/doc/html/rfc7208#section-3.2). Provider records are not interchangeable.
