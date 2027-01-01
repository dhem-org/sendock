import { randomUUID } from "node:crypto";
import type { Webhook, WebhookDelivery } from "@sendock/contracts";
import { SendockError, type WebhookStore } from "@sendock/core";
import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { attempts as a, deliveries as d, webhooks as w } from "./schema.js";
import { sendingState } from "./usage.js";
import { webhookOutbox } from "./webhook-outbox.js";

const active = (org: string, id: string) =>
  and(eq(w.id, id), eq(w.organizationId, org), isNull(w.deletedAt));
const owned = (org: string, id: string) => and(eq(d.id, id), eq(w.organizationId, org));
function endpoint({ id, url, events, enabled, createdAt }: typeof w.$inferSelect): Webhook {
  return { id, url, events, enabled, createdAt: createdAt.toISOString() };
}
function view({
  id,
  endpointId,
  eventId,
  type,
  status,
  attempts,
  replays,
  createdAt,
  runAt,
}: typeof d.$inferSelect): WebhookDelivery {
  return {
    id,
    endpointId,
    eventId,
    type,
    status,
    attempts,
    replays,
    createdAt: createdAt.toISOString(),
    nextAttemptAt: status === "pending" && runAt ? runAt.toISOString() : null,
  };
}
// Bound the synchronous fan-out on each history write, even with racing creates.
async function checkCapacity(tx: NodePgDatabase, org: string, limit: number) {
  const [active] = await tx
    .select({ total: count() })
    .from(w)
    .where(and(eq(w.organizationId, org), eq(w.enabled, true), isNull(w.deletedAt)));
  if (!active || active.total >= limit)
    throw new SendockError(
      "state_conflict",
      "Active webhook endpoint limit reached. Disable an endpoint first.",
    );
}
export function webhookStore(db: NodePgDatabase): WebhookStore {
  return {
    ...webhookOutbox(db),
    async create(organizationId, id, input, secret) {
      return db.transaction(async (tx) => {
        const state = await sendingState(tx, organizationId, "no key update");
        await checkCapacity(tx, organizationId, state.policy.webhookLimit ?? 32);
        const [row] = await tx
          .insert(w)
          .values({ organizationId, id, ...input, secret })
          .returning();
        if (!row) throw new Error("Missing endpoint");
        return endpoint(row);
      });
    },
    async list(org, { after, limit }) {
      return (
        await db
          .select()
          .from(w)
          .where(
            and(
              eq(w.organizationId, org),
              isNull(w.deletedAt),
              after ? gt(w.id, after) : undefined,
            ),
          )
          .orderBy(w.id)
          .limit(limit + 1)
      ).map(endpoint);
    },
    async get(org, id) {
      const [row] = await db.select().from(w).where(active(org, id));
      return row ? endpoint(row) : null;
    },
    async change(org, id, change) {
      return db.transaction(async (tx) => {
        const enabling = change !== "delete" && "enabled" in change && change.enabled;
        const state = enabling ? await sendingState(tx, org, "no key update") : null;
        const match = active(org, id);
        const [current] = await tx.select().from(w).where(match).for("no key update");
        if (!current) return null;
        if (state && !current.enabled)
          await checkCapacity(tx, org, state.policy.webhookLimit ?? 32);
        const patch =
          change === "delete"
            ? {
                deletedAt: sql`now()`,
                enabled: false,
                secret: null,
                previousSecret: null,
                previousUntil: null,
                url: "",
              }
            : "rotate" in change
              ? {
                  secret: change.rotate,
                  previousSecret: current.secret,
                  previousUntil: sql`now()+interval '5 minutes'`,
                }
              : {
                  ...change,
                  generation:
                    current.generation +
                    Number(
                      (change.url !== undefined && change.url !== current.url) ||
                        (change.enabled === false && current.enabled),
                    ),
                };
        const [row] = await tx.update(w).set(patch).where(match).returning();
        return row ? endpoint(row) : null;
      });
    },
    async test(org, id) {
      return db.transaction(async (tx) => {
        const [target] = await tx.select().from(w).where(active(org, id)).for("share");
        if (!target) return null;
        if (!target.enabled)
          throw new SendockError("state_conflict", "Enable the endpoint before testing.");
        const eventId = randomUUID();
        const type = "webhook.test";
        const payload = JSON.stringify({
          version: 1,
          id: eventId,
          type,
          timestamp: new Date().toISOString(),
          data: null,
        });
        const [row] = await tx
          .insert(d)
          .values({ endpointId: id, eventId, type, generation: target.generation, payload })
          .returning();
        return row ? view(row) : null;
      });
    },
    async deliveries(org, id, { after, limit }) {
      const [target] = await db
        .select({ id: w.id })
        .from(w)
        .where(and(eq(w.id, id), eq(w.organizationId, org)));
      if (!target) return null;
      return (
        await db
          .select()
          .from(d)
          .where(and(eq(d.endpointId, id), after ? gt(d.id, after) : undefined))
          .orderBy(d.id)
          .limit(limit + 1)
      ).map(view);
    },
    async payload(org, id) {
      const [row] = await db
        .select({ payload: d.payload })
        .from(d)
        .innerJoin(w, eq(d.endpointId, w.id))
        .where(owned(org, id));
      return row?.payload ?? null;
    },
    async delivery(org, id) {
      const [row] = await db
        .select({ delivery: d })
        .from(d)
        .innerJoin(w, eq(d.endpointId, w.id))
        .where(owned(org, id));
      return row ? view(row.delivery) : null;
    },
    async attempts(org, id, { after, limit }) {
      const [target] = await db
        .select({ id: d.id })
        .from(d)
        .innerJoin(w, eq(d.endpointId, w.id))
        .where(owned(org, id));
      if (!target) return null;
      const rows = await db
        .select()
        .from(a)
        .where(and(eq(a.deliveryId, id), after ? gt(a.id, after) : undefined))
        .orderBy(a.id)
        .limit(limit + 1);
      return rows.map(({ id, attempt, startedAt, finishedAt, httpStatus, error }) => ({
        id,
        attempt,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt?.toISOString() ?? null,
        httpStatus,
        error,
      }));
    },
    async replay(org, id) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ delivery: d, endpoint: w })
          .from(d)
          .innerJoin(w, eq(d.endpointId, w.id))
          .where(owned(org, id))
          .for("no key update");
        if (!row) return null;
        if (
          row.delivery.status !== "failed" ||
          !row.endpoint.enabled ||
          row.delivery.generation !== row.endpoint.generation
        )
          throw new SendockError(
            "state_conflict",
            "Replay requires a failed delivery to the same active endpoint generation.",
          );
        const [updated] = await tx
          .update(d)
          .set({
            replays: row.delivery.replays + 1,
            cycleAttempts: 0,
            terminalAt: null,
            runAt: sql`now()`,
            relayAt: sql`now()`,
            status: "pending",
          })
          .where(eq(d.id, id))
          .returning();
        return updated ? view(updated) : null;
      });
    },
  };
}
