# Amazon SES v2 installation

**Opt in only.** The default Compose example stays on SMTP/Mailpit. Use one provider, AWS account, Region and configuration set per installation. SES needs outbound AWS API access, not a public callback. Setup below creates billable resources and can enable external sending. Review it with the account and DNS owners first. The automated suite uses no AWS account.

## 1. Plan the sending boundary

Choose a commercial AWS Region with SES, SNS and SQS. Use a dedicated account or tightly scoped roles, TLS and the [SDK default credential chain](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html), preferably workload roles. Don't use SES SMTP credentials. Keep endpoint overrides, AWS profiles, SDK middleware and proxies under operator control. Disable request/response logging and proxy retries.

- Check [sandbox status](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html) and [quotas](https://docs.aws.amazon.com/ses/latest/dg/quotas.html) in that Region. Sandbox defaults are 200 recipients per rolling 24 hours and one per second; only verified destinations or the SES simulator are allowed. Request production access before general sending. Sender verification remains required. Quotas count recipients, not Sendock requests. The SES v2 limit of 50 recipients per call and 40 MB encoded message size does not change Sendock's smaller body limits or one-call-per-recipient design.
- [Sendock policies](usage.md) can restrict recipients, intake and organization reputation, but do not replace SES quotas, sandbox verification, provider alarms or per-second pacing. Customer [webhooks](webhooks.md) never consume SNS messages or assert provider outcomes.
- Size intake and concurrency for the approved sending rate. The default worker concurrency of five is **not** a rate limiter. Sustained throttling can exhaust local retries. Configure alarms for SES sending pauses, quotas, bounce/complaint rates, SNS failed deliveries, SQS oldest-message age and dead letters.
- Keep [account-level suppression](https://docs.aws.amazon.com/ses/latest/dg/sending-email-suppression-list.html) for bounces and complaints. Review any configuration-set override. SES may accept a message and then suppress delivery. Sendock never reads, edits or exposes the shared list; it only reports the outcome for the caller's own recipient. Local removal cannot override SES.

## 2. Configure authenticated feedback before sending

Create an SES configuration set (example `receipts`), dedicated **Standard** SNS topic `sendock-feedback`, Standard SQS queue `sendock-feedback`, and separate Standard dead-letter queue (DLQ) in the same account and Region. Use encryption at rest, restricted readers and appropriate retention. Suggested starting point: 180-second visibility, five receives before redrive, four-day source retention, 14-day DLQ retention. Allow time for the whole batch of ten to commit and delete. Messages can contain addresses, headers, subject and provider diagnostics; treat queues, backups and DLQ as sensitive.

**Authentication is AWS service-to-service authorization plus authenticated SDK reads over HTTPS.** A JSON `TopicArn` or attempt tag alone is not authentication. Do not expose `parseFeedback` or `sendock.ingest` as an HTTP route. Unlike an SNS HTTPS subscription, this design does not fetch certificates or follow confirmation links. It requires both policy boundaries below. An Allow alone does not exclude same-account writers.

Replace **all** example ARNs and IDs. Merge these data-plane statements into operator-controlled resource policies. Remove other writer grants, restrict policy/subscription changes and enforce TLS. The explicit Denies also prevent direct test messages or arbitrary replays; protect redrive permissions and investigate failures before controlled recovery.

[Topic policy](https://docs.aws.amazon.com/ses/latest/dg/event-publishing-add-event-destination-sns.html): only this SES configuration set may publish.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Service": "ses.amazonaws.com" },
      "Action": "sns:Publish",
      "Resource": "arn:aws:sns:us-east-1:123456789012:sendock-feedback",
      "Condition": {
        "StringEquals": {
          "aws:SourceAccount": "123456789012",
          "aws:SourceArn": "arn:aws:ses:us-east-1:123456789012:configuration-set/receipts"
        }
      }
    },
    {
      "Effect": "Deny",
      "Principal": "*",
      "Action": "sns:Publish",
      "Resource": "arn:aws:sns:us-east-1:123456789012:sendock-feedback",
      "Condition": {
        "ArnNotEquals": {
          "aws:SourceArn": "arn:aws:ses:us-east-1:123456789012:configuration-set/receipts"
        }
      }
    }
  ]
}
```

[Queue policy](https://docs.aws.amazon.com/sns/latest/dg/sns-sqs-as-subscriber.html): only this SNS topic may enqueue.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Service": "sns.amazonaws.com" },
      "Action": "sqs:SendMessage",
      "Resource": "arn:aws:sqs:us-east-1:123456789012:sendock-feedback",
      "Condition": {
        "ArnEquals": { "aws:SourceArn": "arn:aws:sns:us-east-1:123456789012:sendock-feedback" }
      }
    },
    {
      "Effect": "Deny",
      "Principal": "*",
      "Action": "sqs:SendMessage",
      "Resource": "arn:aws:sqs:us-east-1:123456789012:sendock-feedback",
      "Condition": {
        "ArnNotEquals": { "aws:SourceArn": "arn:aws:sns:us-east-1:123456789012:sendock-feedback" }
      }
    }
  ]
}
```

1. Subscribe the queue ARN to the topic from the same account. Confirm the subscription is active. **Raw message delivery must be off**: Sendock validates the SNS Notification envelope. Configure a subscription DLQ for failures before messages reach SQS; the consumer DLQ only covers messages already in the queue.
2. In SES → Configuration sets → `receipts` → Event destinations, enable an SNS destination targeting this topic. Select Send, Delivery, Delivery delay, Bounce, Complaint, Reject and Rendering failure. Do not enable open/click tracking. Do not use identity-only SNS notifications: those lack the required configuration-set event structure and custom tags. Review feedback forwarding separately; ensure there is a monitored return address until feedback works.
3. Restrict access to this configuration set and its event destinations. The worker checks the region/account/queue format, exact topic, SES sending account, configuration-set tag, attempt UUID and single destination. PostgreSQL derives the organization and matches the address and message ID. Invalid, uncorrelated or uncommitted messages are **not deleted**. Investigate `feedback_error` and DLQ age without dumping payloads to logs.

## 3. Assign IAM and start the hosts

Use separate runtime roles. No runtime permission to publish to SNS, write SQS messages, modify destinations, remove suppressions or delete identities is needed.

| Principal      | Required operations                                                                                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API/management | `ses:GetEmailIdentity` for managed domains. Add `ses:CreateEmailIdentity` only for explicit provisioning and `ses:PutEmailIdentityMailFromAttributes` only if configuring a new custom return path. |
| Worker         | `ses:SendEmail` for authorized identities and configuration set; `sqs:ReceiveMessage` and `sqs:DeleteMessage` on the single source queue.                                                           |
| Operator       | Configure resources, policies, quotas, monitoring and DLQs separately. For customer-managed KMS keys grant only required service encryption/data-key and consumer decryption permissions.           |

Scope actions to the relevant ARNs where [supported by SES](https://docs.aws.amazon.com/service-authorization/latest/reference/list_sesv2.html). Check permission boundaries and key policies. The runtime never configures the event pipeline or requests production access.

Start from the [source setup](embedding.md), not the development seed. Set `DATABASE_URL` on both processes and `REDIS_URL` on the worker, run `bun install --frozen-lockfile`, `bun run migrate` and [bootstrap](api-keys.md) once as needed. Use these additional environment settings:

```sh
# Both API and worker
export SENDOCK_PROVIDER=ses AWS_REGION=us-east-1 SES_CONFIGURATION_SET=receipts
# Optional: use only a dedicated, unused label under every sender domain
# export SES_MAIL_FROM_LABEL=bounce
# Worker only
export SES_TOPIC_ARN=arn:aws:sns:us-east-1:123456789012:sendock-feedback
export SES_QUEUE_URL=https://sqs.us-east-1.amazonaws.com/123456789012/sendock-feedback
```

Run `node apps/server/dist/index.js` and `node apps/worker/dist/index.js` separately under their roles after building. No SMTP settings are required. Before switching provider, account, Region or policy: stop intake, drain and reconcile old work, back up, disable domains, then change **every** host together. Recheck before enabling. The persisted policy binds Region, configuration set and MAIL FROM label, not the AWS credential identity. Changing policies invalidates queued work. An unconfigured SMTP mount cannot clear an SES requirement; to move back, retire the SES registration and verify a fresh one. Reissue domain-scoped keys for new registration IDs.

## 4. Verify a sender

Use [domain onboarding](domains.md) and the [admin helper](api-keys.md#use-the-api). Publish the independent `_sendock` TXT record. `POST /domains/{id}/verify` checks ownership and, on a match, **reads** the SES identity. No automatic creation. If missing, explicitly provision with both `domains:manage` and `domains:provision`:

```sh
admin -X POST "$BASE/domains/$id/provision" | jq '{domain,providerMessage,provider}'
# After DNS propagation and SES verification:
admin -X POST "$BASE/domains/$id/verify" | jq '{domain,ownership,providerMessage,provider}'
```

- Provision requires prior verification, fresh proof and no suspension. It creates a missing [domain identity](https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html) with Easy DKIM (2048-bit). Publish all three CNAMEs exactly as returned, using the [SES signing hosted zone](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_DkimAttributes.html), not a guessed suffix. Disable DNS proxying. Allow up to 72 hours. Missing tokens/zone, disabled signing, pending verification, BYODKIM or unsupported replicas block readiness.
- A [custom MAIL FROM](https://docs.aws.amazon.com/ses/latest/dg/mail-from.html) is optional. For a newly created identity only, Sendock requests `REJECT_MESSAGE` on MX failure. Publish the single returned regional MX and TXT SPF at the **subdomain**, never at the root. Do not add a second SPF policy or replace inbound MX. This integration requires the returned SPF value; use a dedicated name. Configure DMARC with your DNS owner.
- Existing identities are read-only. If settings differ, ask the owner to review them or change the installation policy. No deletion or automatic takeover, even after local deletion. An interrupted creation, concurrent change or failed MAIL FROM request can leave a new identity in AWS; inspect it before proceeding. A database revision conflict cannot undo an external action.
- HTTP 200 alone is insufficient: inspect `providerMessage` and individual DNS results. Sending requires verified ownership, enabled state, matching policy and `providerReady: true`. Checks are on demand, not live account health monitoring. Recheck after changes. A failed provider check blocks dispatch and invalidates queued work.

## 5. Verify operations

`bun run test` exercises SDK mocks and loopback HTTP, including lost replies and delete-after-commit behavior. `bun run test:integration` uses disposable local services and controlled DNS. Neither needs AWS. For an **approved** live staging test, first verify that unauthorized publish/send attempts are denied. Use the [SES mailbox simulator](https://docs.aws.amazon.com/ses/latest/dg/send-an-email-from-console.html) to check success, bounce and complaint through the signed AWS API and real event destination. Confirm local history and blocks, alarms and redrive. Never test with real customers. Simulator behavior is not proof of reputation, suppression-list or inbox behavior.

- Stuck at `submitted`: compare the returned SES message ID with [event records](https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-contents.html). Check the configuration set, permissions, queue age, dead letters and worker. Verify the [event shape](https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-examples.html); no raw delivery. Do not resend to test ingestion.
- `throttled`: check both rate and daily quota. `provider_configuration`: check account pause, IAM, Region, set name and MAIL FROM. `unknown`: [SendEmail](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html) has no idempotency token. Sendock sets [one SDK attempt](https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html), guards against transport replay, and never retries a timeout, lost response or 5xx. See [delivery](delivery.md) for reconciliation.

## Hosted deployments

Sendock organizations isolate credentials, addresses, events and suppressions, **not** the reputation or quotas of an AWS account. The first self-hosted integration does not create SES tenants or pass `TenantName`. Before shared cloud use, map organizations server-side to [SES tenants](https://docs.aws.amazon.com/ses/latest/dg/tenants.html), associate identities/configuration sets, evaluate tenant reputation policies and pausing, and test [tenant-level suppression](https://docs.aws.amazon.com/ses/latest/dg/sending-email-suppression-list-tenant-level.html) and configuration-set overrides. Keep a separate account boundary where shared capacity or enforcement risk is unacceptable. Do not take tenant names from customers or equate provider isolation with authorization.
