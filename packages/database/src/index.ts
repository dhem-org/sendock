import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Email, RecipientStatus } from "@sendock/contracts";
import { type Database, SendockError } from "@sendock/core";
import { and, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Pool } from "pg";
import { domains, emails, events, keys, outbox, recipients, requests } from "./schema.js";

export async function migrateDatabase(pool: Pool) {
  await migrate(drizzle(pool), {
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    migrationsSchema: "sendock",
  });
}

function overall(first: RecipientStatus, states: RecipientStatus[]): Email["status"] {
  if (states.every((state) => state === first)) return first;
  return states.some((s) => s === "accepted" || s === "submitting" || s === "deferred")
    ? "processing"
    : "partial";
}

export function postgresDatabase(pool: Pool): Database {
  const db = drizzle(pool);
  return {
    async findKey(hash) {
      const [key] = await db
        .select({ organizationId: keys.organizationId, permissions: keys.permissions })
        .from(keys)
        .where(and(eq(keys.digest, hash), isNull(keys.revokedAt)));
      return key ?? null;
    },
    async accept(organizationId, message, request) {
      return db.transaction(async (tx) => {
        const id = randomUUID();
        if (request) {
          const inserted = await tx
            .insert(requests)
            .values({ organizationId, ...request, emailId: id })
            .onConflictDoNothing()
            .returning();
          if (!inserted.length) {
            const [prior] = await tx
              .select()
              .from(requests)
              .where(
                and(eq(requests.organizationId, organizationId), eq(requests.key, request.key)),
              );
            if (!prior || prior.hash !== request.hash)
              throw new SendockError("idempotency_conflict");
            return { id: prior.emailId, replayed: true };
          }
        }
        const domain = message.from.slice(message.from.lastIndexOf("@") + 1).toLowerCase();
        const [sender] = await tx
          .select()
          .from(domains)
          .where(
            and(
              eq(domains.organizationId, organizationId),
              eq(domains.name, domain),
              isNotNull(domains.verifiedAt),
            ),
          )
          .for("share");
        if (!sender) throw new SendockError("forbidden");
        const { to, ...content } = message;
        await tx.insert(emails).values({ id, organizationId, ...content });
        const jobs = await tx
          .insert(recipients)
          .values(to.map((address, position) => ({ emailId: id, position, address })))
          .returning({ recipientId: recipients.id });
        await tx
          .insert(events)
          .values(jobs.map((job) => ({ ...job, status: "accepted" as const, attempt: 0 })));
        await tx.insert(outbox).values(jobs);
        return { id, replayed: false };
      });
    },
    async get(organizationId, id) {
      const rows = await db
        .select({
          from: emails.from,
          subject: emails.subject,
          createdAt: emails.createdAt,
          recipient: {
            address: recipients.address,
            status: recipients.status,
            attempts: recipients.attempts,
          },
        })
        .from(emails)
        .innerJoin(recipients, eq(emails.id, recipients.emailId))
        .where(and(eq(emails.id, id), eq(emails.organizationId, organizationId)))
        .orderBy(recipients.position);
      const first = rows[0];
      if (!first) return null;
      return {
        id,
        from: first.from,
        subject: first.subject,
        createdAt: first.createdAt.toISOString(),
        status: overall(
          first.recipient.status,
          rows.map((row) => row.recipient.status),
        ),
        recipients: rows.map((row) => row.recipient),
      };
    },
    async reserveBatch() {
      // Lease, don't acknowledge. A failed publish or lost Redis job is recoverable.
      const result = await db.execute<{ recipient_id: string }>(sql`
        WITH due AS (
          SELECT recipient_id FROM sendock.outbox WHERE relay_at <= now()
          ORDER BY relay_at LIMIT 100 FOR UPDATE SKIP LOCKED
        )
        UPDATE sendock.outbox AS o SET relay_at = now() + interval '10 seconds'
        FROM due WHERE o.recipient_id = due.recipient_id RETURNING o.recipient_id
      `);
      return result.rows.map((r) => r.recipient_id);
    },
    async claim(recipientId) {
      return db.transaction(async (tx) => {
        const match = eq(outbox.recipientId, recipientId);
        const [job] = await tx
          .select()
          .from(outbox)
          .where(and(match, lte(outbox.runAt, sql`now()`)))
          .for("update");
        if (!job) return null;
        const [row] = await tx
          .select({ recipient: recipients, email: emails })
          .from(recipients)
          .innerJoin(emails, eq(emails.id, recipients.emailId))
          .where(eq(recipients.id, recipientId));
        if (!row) throw new Error("Missing recipient");
        const { recipient, email } = row;
        // A worker disappeared after committing intent. Never repeat the SMTP call.
        if (recipient.status === "submitting") {
          await tx
            .update(recipients)
            .set({ status: "unknown" })
            .where(eq(recipients.id, recipientId));
          await tx
            .insert(events)
            .values({ recipientId, status: "unknown", attempt: recipient.attempts });
          await tx.delete(outbox).where(match);
          return null;
        }
        if (recipient.status !== "accepted" && recipient.status !== "deferred")
          throw new Error("Invalid outbox state");
        const attempt = recipient.attempts + 1;
        const expiry = sql`now()+interval '2 minutes'`;
        await tx.update(outbox).set({ runAt: expiry, relayAt: expiry }).where(match);
        await tx
          .update(recipients)
          .set({ status: "submitting", attempts: attempt })
          .where(eq(recipients.id, recipientId));
        await tx.insert(events).values({ recipientId, status: "submitting", attempt });
        return {
          recipientId,
          attempt,
          to: recipient.address,
          from: email.from,
          subject: email.subject,
          ...(email.text !== null ? { text: email.text } : {}),
          ...(email.html !== null ? { html: email.html } : {}),
        };
      });
    },
    async finish({ recipientId, attempt }, status, retrySeconds) {
      await db.transaction(async (tx) => {
        const match = eq(outbox.recipientId, recipientId);
        const [job] = await tx.select().from(outbox).where(match).for("update");
        if (!job) return;
        const updated = await tx
          .update(recipients)
          .set({ status })
          .where(
            and(
              eq(recipients.id, recipientId),
              eq(recipients.status, "submitting"),
              eq(recipients.attempts, attempt),
            ),
          )
          .returning({ id: recipients.id });
        if (!updated.length) return;
        await tx.insert(events).values({ recipientId, status, attempt });
        if (status === "deferred") {
          const due = sql`now() + ${retrySeconds} * interval '1 second'`;
          await tx.update(outbox).set({ runAt: due, relayAt: due }).where(match);
        } else await tx.delete(outbox).where(match);
      });
    },
  };
}
