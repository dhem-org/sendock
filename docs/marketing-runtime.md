# Marketing delivery runtime

Marketing dispatch is off until configured. Set `SENDOCK_MARKETING_URL` on **both API and worker** to the same externally reachable HTTPS base, including the API mount and `/marketing/public`, without a trailing slash, credentials, query or fragment. For standalone deployments:

```sh
SENDOCK_MARKETING_URL=https://mail.example.org/v1/marketing/public
```

Route GET and POST directly to that mount without redirects, sign-in or an intervening body parser. Never log capability URLs in access logs, proxies or analytics. Only for local development, HTTP on loopback is accepted outside production. Configure the organization's verified marketing sender and permissions separately. Setting this URL does not subscribe contacts.

## Worker configuration

The marketing consumer uses `sendock-marketing` on the worker's existing Redis connection settings. Only recipient IDs enter the queue. `SENDOCK_MARKETING_CONCURRENCY` sets simultaneous jobs per worker (1–100; default 2). `SENDOCK_MARKETING_RATE_PER_SECOND` limits job starts across consumers of the same queue (1–10000; default 5). Use the same rate on every replica. Transactional jobs use their own consumer (`SENDOCK_DISPATCH_CONCURRENCY`, default 5); optionally cap them with `SENDOCK_DISPATCH_RATE_PER_SECOND` (1–10000, unlimited by default). Reserve more concurrency for receipts and leave headroom in the provider's aggregate rate budget. Separate consumers prevent either backlog starving the other. These controls do not change webhook concurrency. Readiness includes the marketing consumer and relay when enabled.

`SENDOCK_PROVIDER` selects the provider family for both streams. The worker requires independent delivery settings for marketing; it does not fall back to transactional SMTP credentials or the transactional SES configuration set.

- **SMTP:** Set `MARKETING_SMTP_HOST` and `MARKETING_SMTP_PORT`. Supply both `MARKETING_SMTP_USER` and `MARKETING_SMTP_PASSWORD` for authentication. Port 465 uses implicit TLS. Production and authenticated connections require TLS. For a local Mailpit container, use `mailpit` and `1025` on its network.
- **SES:** Set `MARKETING_SES_CONFIGURATION_SET`, `MARKETING_SES_TOPIC_ARN` and `MARKETING_SES_QUEUE_URL` to distinct marketing resources. Follow the [SES setup](ses.md) for a second configuration set, dedicated SNS topic and dedicated standard SQS queue with restrictive source policies and redrive. Grant the worker access to both. Identity checks use the same region, account and MAIL FROM configuration; a second poller ingests marketing feedback.

Both transports add `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` when the trusted delivery includes an unsubscribe URL. Configure the sending service to DKIM-sign **both** headers using a domain aligned with From. Verify the received signature and HTTPS endpoint before enabling production traffic; adding headers alone does not guarantee one-click support.

For embedding, supply `postgresDatabase(pool, { marketingUrl })` on both hosts. Pass `marketing: { queue, provider }` to the worker's `createSendock` using a separate `marketingQueue(redisUrl, logger, { prefix, ratePerSecond })` and a provider with matching identity policy. Run `createMarketingWorker(sendock, { concurrency, pollMs })` alongside the transactional worker. Drain consumers and feedback pollers before closing queues, clients and the pool.
