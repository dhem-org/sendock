# Production self-hosting

Use [compose.production.yaml](../compose.production.yaml) **by itself** on a dedicated Linux Docker host with Compose v2+, reliable persistent storage, accurate time and an HTTPS reverse proxy. This is a single-host deployment, not HA. A host or disk failure requires recovery. The default `compose.yaml` is disposable development infrastructure with a known database password, seed and Mailpit. Never promote it or reuse its volumes.

## First installation

Work from a reviewed checkout. Keep the Compose project name (`sendock-production`) stable: it names the persistent PostgreSQL volume. From the repository root, in a clean operator shell (existing exported variables override the file):

```sh
# Once, outside the checkout and Docker build context. Do not overwrite on upgrades.
mkdir -m 700 /etc/sendock
( set -euC; umask 077
  {
    printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)"
    printf 'SENDOCK_DB_PASSWORD=%s\n' "$(openssl rand -hex 32)"
    printf 'SENDOCK_WEBHOOK_KEY=%s\n' "$(openssl rand -base64 32)"
  } > /etc/sendock/production.env
)
```

Complete the private file before starting. Never log rendered Compose configuration, inspect output or the environment. Restrict access to the Docker socket as root access. Use single quotes in the env file for literal values containing `$` or `#`.

- Give each build a unique local tag via `SENDOCK_IMAGE` (e.g. `sendock:release-01`; default `sendock:local`). Keep the last working image and revision. Node 24 runs as `node` with a read-only filesystem. Bun 1.4.5 is build-only. No registry publication, BuildKit extensions or telemetry service required.
- For [permission-based marketing](marketing.md), review 0010–0011, provision an independent [marketing transport](marketing-runtime.md), and protect public preference URLs. Existing installations need not enable dispatch. Never log recipient-link paths or tokens.
- SMTP: set `SMTP_HOST` and `SMTP_PORT`, plus both `SMTP_USER` and `SMTP_PASSWORD` if authenticated. On upgrade, check existing SMTP relays: the production worker now requires TLS (implicit on 465, STARTTLS otherwise). Verify relay authorization, certificates and quotas before cutover. Alternatively configure [SES](ses.md) with `SENDOCK_PROVIDER=ses`, `AWS_REGION`, `SES_CONFIGURATION_SET`, optional `SES_MAIL_FROM_LABEL`, and worker `SES_TOPIC_ARN` and `SES_QUEUE_URL`. Supply separate AWS workload roles or secure role mounts via your orchestrator. The file doesn't forward shell AWS credentials.
- The dashboard is off. For `SENDOCK_DASHBOARD=standalone`, follow [dashboard configuration](dashboard.md#standalone-api-environment), including a separate auth secret, public HTTPS origin, trusted proxies and independent account mail. The example forwards the standalone email/password settings; add any optional OAuth or managed settings explicitly.
- Back up all secrets separately, especially the stable [webhook encryption key](webhooks.md) and auth secret. Use hex for the database password because it goes into a URL. PostgreSQL initializes passwords and a non-superuser `sendock` schema creator **only on an empty volume**. Rotate database passwords in PostgreSQL as well as the secret store, not by changing this file alone.

```sh
dc() { docker compose --env-file /etc/sendock/production.env -f compose.production.yaml "$@"; }
dc config -q
dc build migrate
dc up -d --no-build --wait --wait-timeout 180
dc ps -a
curl -fsS http://127.0.0.1:3000/ready
```

The single image runs a one-shot migrator, HTTP server and worker. `migrate` must exit 0 before either service starts. A successful migration does **not** create a customer, key or verified sender. No seed runs. For a legacy Docker builder use `DOCKER_BUILDKIT=0 docker build -f docker/Dockerfile -t sendock:release-01 .` with the matching `SENDOCK_IMAGE` instead of `dc build migrate`.

For an empty installation, bootstrap **once** to a new, private file. Run as a non-root operator with Docker access and a writable private directory outside the checkout. See [developer credentials](api-keys.md) or substitute `owner.js /private/setup "$OWNER_EMAIL"` for a [human owner](dashboard.md#self-hosting-and-upgrades). For an existing organization supply its UUID per those guides. Never print the file.

```sh
private=$(mktemp -d)
dc run --rm -T --no-deps --user "$(id -u):$(id -g)" -v "$private:/private" migrate \
  node apps/runtime/dist/bootstrap.js /private/admin
```

Securely transfer the credential, provision [domains](domains.md), scoped keys and [sending controls](usage.md). Start with a sandbox allowlist. Validate one approved test recipient, idempotent retry, status and expected provider evidence before opening traffic. `submitted` is not delivery.

## Health and capacity

Publish only the reverse proxy. It should forward to loopback `API_HOST_PORT` (default 3000), set trusted forwarding headers itself, enforce request size, rate limits and timeouts, exclude probe paths, disable body/header/query logging and never automatically retry POSTs. Limit egress, especially from the worker. PostgreSQL and Redis use an internal Docker network with no published ports. Don't attach unrelated containers. Redis has no authentication on this isolated network; use authenticated TLS for external infrastructure.

- `/health` checks API liveness. `/ready` checks a writable PostgreSQL connection and matching migration ledger. A failed probe returns 503 without dependency details. API acceptance does not require Redis, workers or a live mail provider.
- `dc ps` checks worker readiness via its **container-local** `127.0.0.1:3001/ready` (`SENDOCK_WORKER_HEALTH_PORT` enables it outside Compose). It checks recent successful relay polls, database readiness, Redis, queue pause state and running consumers for enabled queues. Neither probe sends mail, tests credentials, checks DNS nor proves feedback is arriving. Restart policies cover process exits, not unhealthy containers. Alert on unhealthy/restarting services and stalled queues.
- `dc logs --since 15m server worker migrate` shows bounded error names, lifecycle events and nonempty `observations` counts per minute and on shutdown. API acceptance counts messages, dispatch counts outcomes, provider counts new feedback and webhook counts attempts. These are not billing records. Alert on sustained errors, unknown handoffs, webhook failures, SQS age/DLQ, [complaint and bounce rates](usage.md), disk/WAL growth, OOMs and backup age. Keep logs private. Docker local logs rotate at 3 × 10 MiB per service.
- Budget beyond the limits for the host, proxy, builds, backups and WAL. Defaults per app: 512 MiB/1 CPU (`SENDOCK_APP_MEMORY`, `SENDOCK_APP_CPUS`), PostgreSQL 1 GiB/2 CPUs (`SENDOCK_DB_MEMORY`, `SENDOCK_DB_CPUS`), Redis 256 MiB/1 CPU with 128 MB `noeviction` maxmemory (`SENDOCK_REDIS_MEMORY`, `SENDOCK_REDIS_MAXMEMORY`). Leave headroom for Redis overhead; full Redis blocks publishing. PostgreSQL outboxes recover lost jobs. Never share these queues. Start at five concurrent sends and five webhook requests per worker (`SENDOCK_DISPATCH_CONCURRENCY`, `SENDOCK_WEBHOOK_CONCURRENCY`, each 1–100). Load test CPU, memory, provider rate and connection budgets (default pool up to ten per process) before raising limits.

Check due work with `dc exec postgres psql -U sendock -d sendock`. Alert on sustained growth or oldest overdue age above your delivery target; future scheduled retries and active leases aren't overdue.

```sql
SELECT 'mail' AS queue, count(*) AS due, now()-min(run_at) AS oldest_overdue
FROM sendock.outbox WHERE run_at <= now()
UNION ALL
SELECT 'webhooks', count(*), now()-min(run_at)
FROM sendock.webhook_deliveries WHERE run_at <= now();
```

## Backup and restore

PostgreSQL is authoritative, including both outboxes, sessions, suppressions, encrypted endpoint secrets, idempotency, migration journal, ledger and daily projections. Redis persistence is disabled; don't restore Redis or copy a running PostgreSQL volume. Set recovery time and data loss targets. Schedule encrypted, access-controlled, off-host backups, monitor failures, verify checksums, expire old copies and **practice restores**. For tighter recovery points use PostgreSQL physical backups plus continuous WAL archiving and tested point-in-time recovery. A logical dump is consistent online but misses subsequent commits and external side effects.

For the dedicated Compose database, from the same shell with `dc` defined, use an existing private backup directory outside the checkout. Stop writers first for a cutover snapshot.

```sh
( set -euC; umask 077
  archive=/private/backups/sendock-$(date -u +%Y%m%dT%H%M%SZ).dump
  dc exec -T postgres pg_dump -U sendock -Fc -n sendock sendock > "$archive.partial"
  dc exec -T postgres pg_restore -l < "$archive.partial" >/dev/null
  mv "$archive.partial" "$archive"
  sha256sum "$archive" > "$archive.sha256"
)
```

Restore **only trusted dumps** to a fresh, isolated project with a unique name, empty volume, matching PostgreSQL major, matching app image and secure configuration. Don't run `up` for the whole project. Keep egress blocked and all senders, pollers and webhook workers stopped. Use a fresh project name per drill. Set `archive` to the verified absolute path; stop on any error.

```sh
drill() { dc -p sendock-restore-01 "$@"; }
sha256sum -c "$archive.sha256" &&
  drill up -d --wait postgres &&
  drill exec -T postgres pg_restore -U sendock -d sendock --no-owner --no-privileges \
    --single-transaction < "$archive" &&
  drill run --rm -T --no-deps migrate
```

Inspect counts, migration history, recent intake, outboxes, policy, suppressions and the [ledger reconciliation query](usage.md#read-usage) for each organization on the restored database. The dump doesn't include roles, external secrets or provider configuration. Test a drill without live delivery. For real recovery, fence the old deployment, use a clean dedicated Redis, recover the original keys and reconcile the gap with upstream logs and provider evidence **before** enabling workers or reopening intake. A restored pending job might already have sent, acknowledged feedback might be missing, revoked credentials might work again and erased data might return. Resolve holds, revocations, suppressions and expired data first. Never blindly replay ambiguous handoffs. Use only the recovered project at cutover.

## Upgrades and rollback

1. Review migrations and release changes. Build a new uniquely tagged image, scan it and rehearse against a restored copy first. Refresh and pin reviewed base and service image digests under your release policy. Don't change PostgreSQL major versions by swapping tags; plan a separate dump/restore or `pg_upgrade`. Allow space and maintenance time for indexes, WAL, the 0003 historical backfill and 0009 webhook timestamp backfill.
2. Pause retention and intake at the proxy. Stop **all** API hosts, including embedded writers. Let due work drain as appropriate, then `dc stop server` (if not already stopped) and `dc stop worker`. Check `drained` and exit codes. SIGTERM/SIGINT stop intake and drain consumers, relays and feedback before closing publishers, provider clients and pools. The standalone process forces exit after 110 seconds; Compose allows 120. Investigate forced stops and [unknown handoffs](delivery.md) before resuming.
3. Take and verify the cutover backup. With the new revision and tag, run `dc up -d --no-build --wait --wait-timeout 600` (increase for large databases). Migrations serialize on a PostgreSQL session lock and check the applied hashes and order. Use direct PostgreSQL, not transaction pooling. Never edit applied SQL. If migration fails, keep traffic closed, check database access, disk, lock waits, release files and migration journal. Resolve the cause before rerunning. Never force ledger entries or seed an upgrade.
4. Verify `dc ps -a`, readiness, logs, outboxes, usage reconciliation and a controlled smoke test. Resume traffic and scheduled maintenance. Roll back with the **matching** previous image, configuration and pre-upgrade database on a fresh volume. Don't run old code against a newer schema. After new writes, prefer a forward fix; restoring a snapshot requires the reconciliation above.

## Retention

Installation-wide, **off by default**. Set independent positive integers (1–36500 elapsed 24-hour days, database time) in the private env file. Omit, leave empty or use `off` to disable a class. Zero isn't immediate deletion; it is invalid. No application startup, migration or worker automatically deletes data.

| Setting                | Eligibility and effect                                                                                                                                                                                                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SENDOCK_CONTENT_DAYS` | From intake, after **every** recipient has left the mail outbox. Clears text and HTML and replaces the subject with `[expired]`.                                                                                                                                                                               |
| `SENDOCK_HISTORY_DAYS` | From event recording, not provider time. Skips recipients with mail work. Removes timeline details and cursors; deletes unneeded rows. Keeps compact source and deduplication identities (recipient, attempt, status, provider event ID and internal ID) for ledger references, late completions and feedback. |
| `SENDOCK_WEBHOOK_DAYS` | From terminal success, failure or cancellation. Removes the delivery, replay payload and attempts together. Pending, sending and replaying work survives. Replay resets the clock. Pre-0009 terminal rows get a full window from upgrade.                                                                      |

The webhook setting also clears the encrypted **previous** signing secret and its deadline after the same number of days from the end of the five-minute rotation overlap. The separate `retiredSecrets` count includes idle endpoints. This does not extend signing eligibility, change the current secret or cancel queued deliveries. Without webhook retention, the previous ciphertext remains until the next rotation or endpoint deletion.

Preview, review the counts and back up before the first irreversible run:

```sh
dc run --rm -T --no-deps migrate node apps/runtime/dist/retention.js
dc run --rm -T --no-deps migrate node apps/runtime/dist/retention.js --apply
```

From source use `bun run retention` or `bun run retention --apply` with `DATABASE_URL` and the same settings. Schedule the apply command via a host timer or cron, for example every five minutes from the checkout with the same explicit Compose arguments as `dc` (shell functions don't carry into cron). Monitor exit status and JSON counts. Each invocation processes at most `SENDOCK_RETENTION_BATCH` (default 500, 1–1000) **per class**, oldest first. Preview is capped too. Each class commits independently, skips busy rows on apply and can be rerun safely. Increase frequency if batches keep filling. Allow for autovacuum and WAL; logical expiry doesn't shrink files immediately.

This is **not** full personal-data erasure. Sender and recipient addresses, current outcomes and message IDs, request hashes and keys, suppression and policy records, ledger facts and daily totals remain. Late authenticated evidence can still update the original intake day, apply blocks and generate new notifications. Expiring a timeline doesn't expire webhook payloads. Set separate policies for backups, logs, provider queues and downstream systems. Dashboard identities, invitations and authentication tables (including session tokens) are outside this job. Treat database reads and backups as sensitive even after retention runs.

## Production review gates

- **Access:** Sendock scopes operations in application code. Database credentials and embedded host callbacks are trusted across tenants. Keep them out of customer processes. Recheck [membership and role changes](dashboard.md) and separately revoke or rotate issued developer keys when someone leaves. A membership change does not revoke keys or recall a claimed handoff.
- **Outbound traffic:** Restrict API and worker egress, including DNS and metadata routes. [Webhook address checks](webhooks.md) cannot identify private services on publicly numbered networks. Keep secrets out of destination paths and queries: endpoint managers can read the full URL.
- **Capacity:** Configure [recipient quotas and request limits](usage.md) before admitting customers. Defaults do not impose those limits. Monitor storage independently: suppressed sends, retained idempotency rows and webhook retries still cost resources. An unknown mail handoff consumes quota; investigate rather than resending.
- **Dependencies:** CI and Docker use the frozen Bun lockfile. Integrity hashes do not establish package safety. Before release, compare the lockfile, Python dependency set and final image against a current approved advisory database, review install scripts and pin reviewed CI actions and container images by immutable revision. Mutable tags and stale advisory data leave supply-chain risk.
- **Recovery:** Require a successful isolated restore and ledger reconciliation before cutover. Record the measured recovery time and backup gap. Redis job recovery cannot reconstruct missing PostgreSQL commits or guarantee exactly-once delivery to external systems.
