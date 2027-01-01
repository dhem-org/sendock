import type { WebhookStore } from "@sendock/core";
import { and, eq, lte, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { webhooks as w, deliveries as d, attempts as a } from "./schema.js";

const terminal = { runAt: null, relayAt: null, terminalAt: sql`clock_timestamp()` };
const attemptRow = (id: string, n: number) => and(eq(a.deliveryId, id), eq(a.attempt, n));
export function webhookOutbox(
  db: NodePgDatabase,
): Pick<WebhookStore, "reserveBatch" | "claim" | "finish"> {
  return {
    async reserveBatch() {
      const result = await db.execute<{ id: string }>(sql`
     WITH due AS (
       SELECT id FROM sendock.webhook_deliveries WHERE relay_at<=now()
       ORDER BY relay_at LIMIT 100 FOR UPDATE SKIP LOCKED
     ) UPDATE sendock.webhook_deliveries d SET relay_at=now()+interval '10 seconds'
       FROM due WHERE d.id=due.id RETURNING d.id`);
      return result.rows.map((r) => r.id);
    },
    async claim(id, maxAttempts) {
      return db.transaction(async (tx) => {
        const match = eq(d.id, id);
        const [job] = await tx
          .select()
          .from(d)
          .where(and(match, lte(d.runAt, sql`now()`)))
          .for("update");
        if (!job) return null;
        if (job.status === "sending") {
          // The receiver might already have processed this attempt. Unlike mail,
          // webhook delivery deliberately retries with the same signed event ID.
          await tx
            .update(a)
            .set({ finishedAt: sql`clock_timestamp()`, error: "worker_expired" })
            .where(attemptRow(id, job.attempts));
        }
        const [target] = await tx
          .select({ endpoint: w, overlap: sql<boolean>`${w.previousUntil}>clock_timestamp()` })
          .from(w)
          .where(eq(w.id, job.endpointId))
          .for("share");
        if (
          !target?.endpoint.enabled ||
          !target.endpoint.secret ||
          target.endpoint.generation !== job.generation
        ) {
          await tx
            .update(d)
            .set({ ...terminal, status: "cancelled" })
            .where(match);
          return null;
        }
        if (job.cycleAttempts >= maxAttempts) {
          await tx
            .update(d)
            .set({ ...terminal, status: "failed" })
            .where(match);
          return null;
        }
        const attempt = job.attempts + 1,
          cycle = job.cycleAttempts + 1;
        const expiry = sql`clock_timestamp()+interval '60 seconds'`;
        await tx
          .update(d)
          .set({
            attempts: attempt,
            cycleAttempts: cycle,
            status: "sending",
            runAt: expiry,
            relayAt: expiry,
          })
          .where(match);
        await tx.insert(a).values({ deliveryId: id, attempt });
        const secrets = [target.endpoint.secret];
        if (target.overlap && target.endpoint.previousSecret)
          secrets.push(target.endpoint.previousSecret);
        return {
          org: target.endpoint.organizationId,
          endpointId: job.endpointId,
          url: target.endpoint.url,
          eventId: job.eventId,
          payload: job.payload,
          secrets,
          attempt,
          cycle,
        };
      });
    },
    async finish(id, attempt, { error, httpStatus }, delay) {
      await db.transaction(async (tx) => {
        const due = sql`clock_timestamp()+${delay}*interval '1 second'`;
        const patch = delay === null ? terminal : { runAt: due, relayAt: due };
        // Fence delayed replies from a prior claim or replay cycle.
        const [updated] = await tx
          .update(d)
          .set({ ...patch, status: delay !== null ? "pending" : error ? "failed" : "succeeded" })
          .where(and(eq(d.id, id), eq(d.attempts, attempt), eq(d.status, "sending")))
          .returning({ id: d.id });
        if (updated)
          await tx
            .update(a)
            .set({ finishedAt: sql`clock_timestamp()`, httpStatus, error })
            .where(attemptRow(id, attempt));
      });
    },
  };
}
