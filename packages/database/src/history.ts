import type { Email, RecipientStatus, Suppression } from "@sendock/contracts";
import { type HistoryStore, SendockError } from "@sendock/core";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { emails, events, outbox, recipients, suppressions as s } from "./schema.js";
import { enforceReputation, reputationGuard } from "./usage.js";

// A row lock cannot protect a missing suppression. Serialize checks and insertions
// for each org/address; order batch locks consistently across overlapping emails.
async function lockAddresses(tx: NodePgDatabase, org: string, addresses: string[]) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(k) FROM (
    SELECT DISTINCT hashtextextended(${org}::uuid::text || ':' || address, 0) AS k
    FROM unnest(${sql.param(addresses)}::text[]) AS input(address) ORDER BY k
  ) locked`);
}

export async function blocks(tx: NodePgDatabase, org: string, addresses: string[]) {
  const canonical = addresses.map((value) => value.toLowerCase());
  await lockAddresses(tx, org, canonical);
  const rows = await tx
    .select({ address: s.address, reason: s.reason })
    .from(s)
    .where(and(eq(s.organizationId, org), inArray(s.address, canonical), isNull(s.removedAt)))
    .orderBy(s.createdAt, s.id);
  return new Map(rows.map((row) => [row.address, row.reason]));
}

function view(row: typeof s.$inferSelect): Suppression {
  const { id, address, reason, createdByKeyId, removedByKeyId, recipientId } = row;
  return {
    id,
    address,
    reason,
    createdByKeyId,
    removedByKeyId,
    recipientId,
    createdAt: row.createdAt.toISOString(),
    removedAt: row.removedAt?.toISOString() ?? null,
  };
}

// Evidence wins over arrival time. A delayed Send cannot erase a delivery,
// and a complaint can follow a successful delivery. History retains both.
const precedence: Record<RecipientStatus, number> = {
  accepted: 0,
  submitting: 0,
  unknown: 0,
  submitted: 1,
  deferred: 2,
  delivered: 3,
  failed: 4,
  rejected: 5,
  suppressed: 6,
  bounced: 7,
  complained: 8,
};

export function historyStore(db: NodePgDatabase): HistoryStore {
  return {
    async list(org, { after, limit, address, reason }) {
      const rows = await db
        .select()
        .from(s)
        .where(
          and(
            eq(s.organizationId, org),
            address ? eq(s.address, address.toLowerCase()) : undefined,
            reason ? eq(s.reason, reason) : undefined,
            after ? gt(s.id, after) : undefined,
          ),
        )
        .orderBy(s.id)
        .limit(limit + 1);
      return rows.map(view);
    },
    async add(organizationId, address, createdByKeyId) {
      return db.transaction(async (tx) => {
        await lockAddresses(tx, organizationId, [address]);
        const [row] = await tx
          .insert(s)
          .values({ organizationId, address, reason: "manual", createdByKeyId })
          .onConflictDoNothing()
          .returning();
        if (!row)
          throw new SendockError("state_conflict", "An active manual suppression already exists.");
        return view(row);
      });
    },
    async remove(org, id, removedByKeyId) {
      const [row] = await db
        .update(s)
        .set({ removedAt: sql`now()`, removedByKeyId })
        .where(and(eq(s.organizationId, org), eq(s.id, id), isNull(s.removedAt)))
        .returning({ id: s.id });
      return !!row;
    },
    async emails(org, { q, status, start, end, page = 1, sort }) {
      const order = sort === "asc" ? asc : desc;
      // On unfiltered pages, bound the recipient aggregation to the indexed email slice.
      const offset = (page - 1) * 20;
      const slice =
        !q && !status && !start && !end
          ? db
              .select({ id: emails.id })
              .from(emails)
              .where(eq(emails.organizationId, org))
              .orderBy(order(emails.createdAt), order(emails.id))
              .limit(21)
              .offset(offset)
          : undefined;
      // Match overall() on detail. Search after grouping so a matching address
      // never hides other recipients from the count or aggregate outcome.
      const outcome = sql<Email["status"]>`case
        when count(distinct ${recipients.status})=1 then min(${recipients.status}::text)
        when bool_or(${recipients.status} in ('accepted','submitting','deferred')) then 'processing'
        else 'partial' end`;
      const rows = await db
        .select({
          id: emails.id,
          from: emails.from,
          subject: emails.subject,
          classification: emails.classification,
          topicId: emails.topicId,
          createdAt: emails.createdAt,
          status: outcome,
          to: sql<string>`(array_agg(${recipients.address} order by ${recipients.position}))[1]`,
          recipientCount: sql<number>`count(*)::int`,
        })
        .from(emails)
        .innerJoin(recipients, eq(recipients.emailId, emails.id))
        .where(
          and(
            eq(emails.organizationId, org),
            slice ? inArray(emails.id, slice) : undefined,
            start ? sql`${emails.createdAt} >= ${`${start}T00:00:00Z`}::timestamptz` : undefined,
            end
              ? sql`${emails.createdAt} < ${`${end}T00:00:00Z`}::timestamptz + interval '24 hours'`
              : undefined,
          ),
        )
        .groupBy(emails.id)
        .having(
          and(
            status ? eq(outcome, status) : undefined,
            q
              ? sql`(strpos(lower(${emails.subject}),lower(${q}))>0 or strpos(lower(${emails.from}),lower(${q}))>0
          or strpos(${emails.id}::text,lower(${q}))>0 or bool_or(strpos(lower(${recipients.address}),lower(${q}))>0))`
              : undefined,
          ),
        )
        .orderBy(order(emails.createdAt), order(emails.id))
        .limit(21)
        .offset(slice ? 0 : offset);
      return {
        data: rows.slice(0, 20).map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
        hasMore: rows.length > 20,
      };
    },
    async events(org, id, { after, limit }) {
      const owned = and(eq(emails.organizationId, org), eq(emails.id, id));
      // Public cursors reveal neither global sequence numbers nor another email's history.
      const [cursor] = after
        ? await db
            .select({ id: events.id })
            .from(emails)
            .innerJoin(recipients, eq(recipients.emailId, emails.id))
            .innerJoin(events, eq(events.recipientId, recipients.id))
            .where(and(owned, eq(events.publicId, after)))
        : await db.select({ id: sql<bigint>`0` }).from(emails).where(owned);
      if (!cursor) return null;
      const rows = await db
        .select({ event: events })
        .from(emails)
        .innerJoin(recipients, eq(recipients.emailId, emails.id))
        .innerJoin(events, eq(events.recipientId, recipients.id))
        .where(and(owned, isNotNull(events.createdAt), gt(events.id, cursor.id)))
        .orderBy(events.id)
        .limit(limit + 1);
      return rows.map(({ event: e }) => {
        if (!e.createdAt || !e.publicId) throw new Error("Missing event details");
        return {
          id: e.publicId,
          recipientId: e.recipientId,
          status: e.status,
          attempt: e.attempt,
          source: e.providerEventId ? "provider" : "sendock",
          reason: e.reason,
          messageId: e.messageId,
          recordedAt: e.createdAt.toISOString(),
          occurredAt: (e.occurredAt ?? e.createdAt).toISOString(),
        };
      });
    },
    async ingest(event) {
      return db.transaction(async (tx) => {
        const { correlationId, messageId, eventId, status, occurredAt } = event;
        const reason = event.reason ?? null;
        // Same lock order as dispatch. The attempt UUID was committed before sending.
        const match = eq(recipients.correlationId, correlationId);
        const [target] = await tx
          .select({ id: recipients.id, organizationId: emails.organizationId })
          .from(recipients)
          .innerJoin(emails, eq(emails.id, recipients.emailId))
          .where(match);
        if (!target) throw new Error("Unmatched feedback");
        const recipientId = target.id;
        const job = eq(outbox.recipientId, recipientId);
        await tx.select().from(outbox).where(job).for("update");
        const [recipient] = await tx.select().from(recipients).where(match).for("update");
        if (!recipient) throw new Error("Stale attempt");
        const { organizationId } = target;
        const address = recipient.address.toLowerCase();
        if (
          address !== event.address.toLowerCase() ||
          (recipient.messageId !== null && recipient.messageId !== messageId)
        )
          throw new Error("Conflicting feedback");
        const risk = (status === "bounced" && reason === "hard_bounce") || status === "complained";
        const state = await reputationGuard(tx, recipient.emailId);
        if (risk) await lockAddresses(tx, organizationId, [address]);
        const [inserted] = await tx
          .insert(events)
          .values({
            recipientId,
            attempt: recipient.attempts,
            status,
            reason,
            messageId,
            providerEventId: eventId,
            occurredAt,
          })
          .onConflictDoNothing()
          .returning({ id: events.id });
        if (!inserted) return false;
        const strongerBounce =
          status === "bounced" &&
          recipient.status === "bounced" &&
          reason === "hard_bounce" &&
          recipient.reason !== "hard_bounce";
        if (precedence[status] > precedence[recipient.status] || strongerBounce) {
          await tx
            .update(recipients)
            .set({ status, reason, messageId, updatedAt: sql`now()` })
            .where(match);
        }
        // Even DeliveryDelay means the provider owns delivery; never schedule a local retry.
        await tx.delete(outbox).where(job);
        if (
          (status === "bounced" && reason === "hard_bounce") ||
          (status === "complained" && reason === "complaint")
        ) {
          await tx
            .insert(s)
            .values({ organizationId, address, reason, recipientId })
            .onConflictDoNothing();
        }
        if (state) await enforceReputation(tx, state, recipientId, inserted.id);
        return true;
      });
    },
  };
}
