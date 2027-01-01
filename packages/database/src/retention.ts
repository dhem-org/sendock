import type { Pool } from "pg";

type Retention = {
  organizationId?: string;
  contentDays?: number | undefined;
  historyDays?: number | undefined;
  webhookDays?: number | undefined;
  batch: number;
  apply: boolean;
};

// Each statement owns a bounded, oldest-first batch. All cutoffs use database
// time and elapsed hours, independent of the host timezone and provider dates.
export async function retentionBatch(pool: Pool, options: Retention) {
  const { batch, apply, contentDays, historyDays, webhookDays, organizationId } = options;
  const scoped = organizationId !== undefined;
  const valid = (n: number, max: number) => Number.isSafeInteger(n) && n > 0 && n <= max;
  if (
    !valid(batch, 1000) ||
    [contentDays, historyDays, webhookDays].some((n) => n !== undefined && !valid(n, 36500))
  )
    throw new RangeError("Invalid retention settings");

  async function expire(days: number | undefined, select: string, purge: string) {
    if (days === undefined) return 0;
    const run = apply === true;
    const result = await pool.query<{ count: number }>(
      `WITH candidates AS (${select} LIMIT $2 ${run ? "FOR UPDATE SKIP LOCKED" : ""})
       ${run ? purge : ""} SELECT count(*)::int AS count FROM candidates`,
      scoped ? [days, batch, organizationId] : [days, batch],
    );
    return result.rows[0]?.count ?? 0;
  }
  const cutoff = "now() - $1::integer * interval '24 hours'";
  const content = await expire(
    contentDays,
    `SELECT m.id FROM sendock.emails m
     WHERE NOT m.content_expired AND m.created_at < ${cutoff}
       ${scoped ? "AND m.organization_id=$3" : ""}
       AND NOT EXISTS (SELECT FROM sendock.recipients r
         JOIN sendock.outbox o ON o.recipient_id=r.id WHERE r.email_id=m.id)
     ORDER BY m.created_at,m.id`,
    `, changed AS (UPDATE sendock.emails m SET content_expired=true, subject='[expired]', body_text=NULL, body_html=NULL
     FROM candidates c WHERE m.id=c.id)`,
  );

  // Ledger facts retain their original FK. Provider IDs and late successful
  // completions must still conflict on insert, before either AFTER trigger runs.
  const history = await expire(
    historyDays,
    `SELECT e.id, (e.provider_event_id IS NOT NULL OR e.status='submitted'
       OR EXISTS (SELECT FROM sendock.usage_ledger l WHERE l.event_id=e.id)) AS keep
     FROM sendock.events e WHERE e.created_at < ${cutoff}
       ${
         scoped
           ? `AND EXISTS (SELECT FROM sendock.recipients r JOIN sendock.emails m ON m.id=r.email_id
         WHERE r.id=e.recipient_id AND m.organization_id=$3)`
           : ""
       }
       AND NOT EXISTS (SELECT FROM sendock.outbox o WHERE o.recipient_id=e.recipient_id)
     ORDER BY e.created_at,e.id`,
    `, deleted AS (DELETE FROM sendock.events e USING candidates c WHERE e.id=c.id AND NOT c.keep
     ), compacted AS (
       UPDATE sendock.events e SET created_at=NULL, public_id=NULL, message_id=NULL,
       occurred_at=NULL, reason=NULL FROM candidates c WHERE e.id=c.id AND c.keep)`,
  );
  const webhooks = await expire(
    webhookDays,
    `SELECT id FROM sendock.webhook_deliveries d
     WHERE terminal_at < ${cutoff}
       ${scoped ? "AND EXISTS (SELECT FROM sendock.webhooks w WHERE w.id=d.endpoint_id AND w.organization_id=$3)" : ""}
     ORDER BY terminal_at,id`,
    ", deleted AS (DELETE FROM sendock.webhook_deliveries d USING candidates c WHERE d.id=c.id)",
  );
  // Rotation stops signing at previous_until. Retire the stored copy even on
  // idle endpoints, under the same row lock used by concurrent rotations.
  const retiredSecrets = await expire(
    webhookDays,
    `SELECT id FROM sendock.webhooks
     WHERE previous_until < ${cutoff} ${scoped ? "AND organization_id=$3" : ""}
     ORDER BY previous_until,id`,
    `, cleared AS (UPDATE sendock.webhooks w SET previous_secret=NULL, previous_until=NULL
     FROM candidates c WHERE w.id=c.id)`,
  );
  return { content, history, webhooks, retiredSecrets };
}
