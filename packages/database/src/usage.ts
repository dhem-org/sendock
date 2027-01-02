import type { SendingPolicy, Totals } from "@sendock/contracts";
import { SendockError, type UsageStore } from "@sendock/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { emails, ledger, daily, organizations as orgs, policyAudit } from "./schema.js";

const utc = sql`(now() AT TIME ZONE 'UTC')`;
const today = sql`${utc}::date`;
const month = sql`date_trunc('month',${utc})::date`;

// Only new intake can increase quota consumption. Serialize those checks against
// one another and policy edits, not against unrelated tenants or provider I/O.
export async function sendingState(
  tx: NodePgDatabase,
  org: string,
  lock: "share" | "no key update",
) {
  const [state] = await tx.select().from(orgs).where(eq(orgs.id, org)).for(lock);
  if (!state) throw new SendockError("not_found");
  return state;
}
export function allowed(policy: SendingPolicy, address: string) {
  return policy.mode === "production" || policy.allow.includes(address.toLowerCase());
}
export async function checkQuota(
  tx: NodePgDatabase,
  org: string,
  policy: SendingPolicy,
  n: number,
) {
  if (!n || (policy.daily === undefined && policy.monthly === undefined)) return;
  const consumed = sql`CASE WHEN category='accepted' THEN amount ELSE -amount END`;
  const [usage] = await tx
    .select({
      day: sql<number>`coalesce(sum(${consumed}) FILTER(WHERE day=${today}),0)`.mapWith(Number),
      month: sql<number>`coalesce(sum(${consumed}),0)`.mapWith(Number),
      dayReset: sql<number>`ceil(extract(epoch from (${today}+1-${utc})))`.mapWith(Number),
      monthReset:
        sql<number>`ceil(extract(epoch from (${month}+interval '1 month'-${utc})))`.mapWith(Number),
    })
    .from(daily)
    .where(
      and(
        eq(daily.organizationId, org),
        sql`day between ${month} and ${today} AND category IN ('accepted','failed','suppressed')`,
      ),
    );
  if (!usage) throw new Error("Missing quota totals");
  if (policy.monthly !== undefined && usage.month + n > policy.monthly)
    throw new SendockError(
      "quota_exceeded",
      "Monthly recipient limit exceeded. Reduce recipients or review limits.",
      usage.monthReset,
    );
  if (policy.daily !== undefined && usage.day + n > policy.daily)
    throw new SendockError(
      "quota_exceeded",
      "Daily recipient limit exceeded. Reduce recipients or review limits.",
      usage.dayReset,
    );
}

type Facts = Record<string, number>;
function totals(rows: Facts[]): Totals {
  const sum = (name: string) => rows.reduce((n, row) => n + (row[name] ?? 0), 0);
  const accepted = sum("accepted"),
    submitted = sum("submitted"),
    suppressed = sum("suppressed"),
    failed = sum("failed");
  const unknown = sum("unknown") - sum("reconciled");
  const billable = submitted - sum("providerSuppressed");
  return {
    accepted,
    submitted,
    suppressed,
    failed,
    billable,
    unknown,
    reserved: accepted - suppressed - failed - billable - unknown,
    delivered: sum("delivered"),
    bounced: sum("bounced"),
    hardBounced: sum("hardBounced"),
    complained: sum("complained"),
  };
}
async function windowRows(db: NodePgDatabase, org: string, days: number) {
  return (
    await db.execute<{ date: string; facts: Facts; current_month: boolean; age: number }>(sql`
    SELECT to_char(${today}-i,'YYYY-MM-DD') AS date, i AS age, ${today}-i>=${month} AS current_month,
      coalesce(jsonb_object_agg(category,amount) FILTER(WHERE category IS NOT NULL),'{}') AS facts
    FROM generate_series(0,${days}::integer-1) i LEFT JOIN sendock.usage_daily
      ON organization_id=${org} AND day=${today}-i GROUP BY i ORDER BY i`)
  ).rows;
}
function reputation(rows: Awaited<ReturnType<typeof windowRows>>, days: number) {
  const { submitted, hardBounced, complained } = totals(rows.slice(0, days).map((r) => r.facts));
  return {
    days,
    submitted,
    hardBounceRate: submitted ? hardBounced / submitted : null,
    complaintRate: submitted ? complained / submitted : null,
  };
}
// Lock only opted-in organizations, before touching addresses or daily totals.
// Positive evidence can be the sample that makes earlier adverse feedback actionable.
export async function reputationGuard(tx: NodePgDatabase, emailId: string) {
  const [row] = await tx
    .select()
    .from(orgs)
    .where(
      and(
        inArray(
          orgs.id,
          tx.select({ id: emails.organizationId }).from(emails).where(eq(emails.id, emailId)),
        ),
        eq(orgs.suspended, false),
        sql`${orgs.policy} ? 'reputation'`,
      ),
    )
    .for("no key update");
  return row;
}
export async function enforceReputation(
  tx: NodePgDatabase,
  state: typeof orgs.$inferSelect,
  recipientId: string,
  eventId: bigint,
) {
  const rule = state.policy.reputation;
  if (!rule || state.suspended) return;
  const fresh = await tx
    .select({ category: ledger.category })
    .from(ledger)
    .where(
      and(
        eq(ledger.recipientId, recipientId),
        eq(ledger.eventId, eventId),
        sql`${ledger.day} BETWEEN ${today} - ${rule.days - 1}::int AND ${today}`,
      ),
    );
  const adverse = fresh.some((r) => r.category === "hardBounced" || r.category === "complained");
  if (!adverse && !fresh.some((r) => r.category === "submitted")) return;
  const rates = reputation(await windowRows(tx, state.id, rule.days), rule.days);
  if (rates.submitted < rule.minimum || (!adverse && rates.submitted !== rule.minimum)) return;
  const reason =
    rule.hardBounceRate && (rates.hardBounceRate ?? 0) >= rule.hardBounceRate
      ? "hard_bounce"
      : rule.complaintRate && (rates.complaintRate ?? 0) >= rule.complaintRate
        ? "complaint"
        : null;
  if (!reason) return;
  await tx
    .update(orgs)
    .set({ suspended: true, sendingGeneration: state.sendingGeneration + 1 })
    .where(eq(orgs.id, state.id));
  await tx.insert(policyAudit).values({
    organizationId: state.id,
    actor: "sendock",
    action: "auto_suspend",
    details: { reason, rule, rates },
  });
}

// Virtual arrival time (GCRA): a bucket can borrow at most burst intervals.
// Row-level conflict handling serializes concurrent hosts; denied requests don't extend the debt.
async function throttle(
  db: NodePgDatabase,
  org: string,
  scope: string,
  rate: NonNullable<SendingPolicy["requests"]>,
) {
  const step = sql`interval '1 minute' / ${rate.requestsPerMinute}::float8`;
  const result =
    await db.execute(sql`INSERT INTO sendock.request_buckets AS b(organization_id,scope,available_at)
    VALUES(${org},${scope},clock_timestamp()+${step})
    ON CONFLICT(organization_id,scope) DO UPDATE SET available_at=greatest(b.available_at,clock_timestamp())+${step}
    WHERE b.available_at<=clock_timestamp()+${step}*${rate.burst - 1} RETURNING 1`);
  if (result.rowCount) return null;
  const [row] = (
    await db.execute<{ wait: number }>(
      sql`SELECT greatest(1,ceil(extract(epoch from (available_at-clock_timestamp()-${step}*${rate.burst - 1}))))::int AS wait FROM sendock.request_buckets WHERE organization_id=${org} AND scope=${scope}`,
    )
  ).rows;
  return row?.wait ?? 1;
}
class BucketExhausted extends Error {
  constructor(readonly seconds: number) {
    super("rate_limited");
  }
}
export function usageStore(db: NodePgDatabase): UsageStore {
  return {
    async change(org, change, actor) {
      await db.transaction(async (tx) => {
        const state = await sendingState(tx, org, "no key update");
        const patch =
          typeof change === "string"
            ? {
                suspended: change === "suspend",
                sendingGeneration:
                  state.sendingGeneration + Number(change === "suspend" && !state.suspended),
              }
            : { policy: change };
        if (
          typeof change !== "string" &&
          change.marketing?.enabled === false &&
          state.policy.marketing?.enabled !== false
        ) {
          // Do not revive pre-stop marketing jobs on a later policy restore.
          await tx.execute(
            sql`update sendock.marketing_settings set generation=generation+1 where organization_id=${org}`,
          );
        }
        await tx.update(orgs).set(patch).where(eq(orgs.id, org));
        await tx.insert(policyAudit).values({
          organizationId: org,
          actor,
          action: typeof change === "string" ? change : "configure",
          details: patch,
        });
      });
    },
    async limit({ organizationId: org, keyId }) {
      const [row] = await db.select({ policy: orgs.policy }).from(orgs).where(eq(orgs.id, org));
      if (!row) throw new SendockError("unauthorized");
      const { requests, perKey } = row.policy;
      const key = `key:${keyId ?? "session"}`;
      if (!requests) return perKey ? throttle(db, org, key, perKey) : null;
      if (!perKey) return throttle(db, org, "org", requests);
      // A key over its own limit must not drain the shared organization bucket.
      try {
        return await db.transaction(async (tx) => {
          const shared = await throttle(tx, org, "org", requests);
          if (shared) return shared;
          const wait = await throttle(tx, org, key, perKey);
          if (wait) throw new BucketExhausted(wait);
          return null;
        });
      } catch (error) {
        if (error instanceof BucketExhausted) return error.seconds;
        throw error;
      }
    },
    async days(org, days) {
      return (await windowRows(db, org, days)).map(({ date, facts }) => ({
        date,
        ...totals([facts]),
      }));
    },
    async summary(org) {
      const [state] = await db.select().from(orgs).where(eq(orgs.id, org));
      if (!state) throw new SendockError("not_found");
      const { policy, suspended } = state;
      const days = policy.reputation?.days ?? 30;
      const rows = await windowRows(db, org, Math.max(days, 31));
      return {
        today: totals(rows.slice(0, 1).map((r) => r.facts)),
        month: totals(rows.filter((r) => r.current_month).map((r) => r.facts)),
        dailyLimit: policy.daily ?? null,
        monthlyLimit: policy.monthly ?? null,
        mode: policy.mode,
        suspended,
        reputation: reputation(rows, days),
      };
    },
  };
}
