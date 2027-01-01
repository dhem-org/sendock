import type { SendingRule } from "./index.js";
import { type HostHooks, hostQuery } from "./host.js";
import { randomUUID } from "node:crypto";
import { reputationGuard, enforceReputation, sendingState, allowed } from "./usage.js";
import { blocks } from "./history.js";
import type { Database } from "@sendock/core";
import { and, eq, lte, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { domains, emails, events, outbox, recipients } from "./schema.js";
import { eligible } from "./domains.js";

export function dispatchStore(
  db: NodePgDatabase,
  sendingRule?: SendingRule,
  claim?: HostHooks["claim"],
): Pick<Database, "reserveBatch" | "claim" | "finish"> {
  return {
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
    async claim(recipientId, policy) {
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
        if (email.contentExpired) throw new Error("Missing dispatch content");
        // Preserve ambiguity even when the sender has since been disabled.
        const expired = recipient.status === "submitting";
        if (!expired && recipient.status !== "accepted" && recipient.status !== "deferred")
          throw new Error("Invalid outbox state");
        const [sender] =
          !expired && email.domainId
            ? await tx
                .select({ id: domains.id })
                .from(domains)
                .where(
                  and(
                    eligible(
                      email.organizationId,
                      email.from.slice(email.from.lastIndexOf("@") + 1).toLowerCase(),
                      policy,
                    ),
                    eq(domains.id, email.domainId),
                    eq(domains.generation, email.domainGeneration),
                  ),
                )
                .for("share")
            : [];
        const state = sender ? await sendingState(tx, email.organizationId, "share") : null;
        const eligiblePolicy =
          state &&
          !state.suspended &&
          state.sendingGeneration === email.sendingGeneration &&
          allowed(state.policy, recipient.address) &&
          (!sendingRule ||
            sendingRule({
              organizationId: email.organizationId,
              from: email.from,
              to: recipient.address,
            }) === true) &&
          (!claim || (await claim(hostQuery(tx), email.organizationId)) === true);
        const block = eligiblePolicy
          ? (await blocks(tx, email.organizationId, [recipient.address])).get(
              recipient.address.toLowerCase(),
            )
          : undefined;
        if (!eligiblePolicy || block) {
          const status = expired ? "unknown" : block ? "suppressed" : "failed";
          const reason = expired
            ? "handoff_expired"
            : (block ?? (sender ? "policy_ineligible" : "domain_ineligible"));
          await tx
            .update(recipients)
            .set({ status, reason, updatedAt: sql`now()` })
            .where(eq(recipients.id, recipientId));
          await tx
            .insert(events)
            .values({ recipientId, status, reason, attempt: recipient.attempts });
          await tx.delete(outbox).where(match);
          return null;
        }
        const attempt = recipient.attempts + 1;
        const correlationId = randomUUID();
        const expiry = sql`now()+interval '2 minutes'`;
        await tx.update(outbox).set({ runAt: expiry, relayAt: expiry }).where(match);
        await tx
          .update(recipients)
          .set({
            status: "submitting",
            attempts: attempt,
            correlationId,
            reason: null,
            updatedAt: sql`now()`,
          })
          .where(eq(recipients.id, recipientId));
        await tx.insert(events).values({ recipientId, status: "submitting", attempt });
        return {
          recipientId,
          correlationId,
          attempt,
          to: recipient.address,
          from: email.from,
          subject: email.subject,
          ...(email.text !== null ? { text: email.text } : {}),
          ...(email.html !== null ? { html: email.html } : {}),
        };
      });
    },
    async finish({ recipientId, attempt, correlationId }, outcome, retrySeconds) {
      const { status, messageId, reason } = outcome;
      await db.transaction(async (tx) => {
        const match = eq(outbox.recipientId, recipientId);
        const [job] = await tx.select().from(outbox).where(match).for("update");
        const [current] = await tx
          .select()
          .from(recipients)
          .where(eq(recipients.id, recipientId))
          .for("update");
        if (!current || current.attempts !== attempt || current.correlationId !== correlationId)
          return;
        if (current.messageId && current.messageId !== messageId && messageId)
          throw new Error("Conflicting submission");
        const state = status === "submitted" ? await reputationGuard(tx, current.emailId) : null;
        // Feedback or handoff expiry can beat the send response. Retain late
        // evidence without downgrading delivery or resurrecting a retry.
        if (!job) {
          if (status !== "submitted") return;
          const [late] = await tx
            .insert(events)
            .values({ recipientId, status, attempt, messageId })
            .onConflictDoNothing()
            .returning({ id: events.id });
          if (state && late) await enforceReputation(tx, state, recipientId, late.id);
          if (current.status === "unknown")
            await tx
              .update(recipients)
              .set({ status, reason: null, messageId, updatedAt: sql`now()` })
              .where(eq(recipients.id, recipientId));
          return;
        }
        if (current.status !== "submitting") return;
        await tx
          .update(recipients)
          .set({
            status,
            reason: reason ?? null,
            messageId: messageId ?? null,
            updatedAt: sql`now()`,
            correlationId: status === "submitted" || status === "unknown" ? correlationId : null,
          })
          .where(eq(recipients.id, recipientId));
        const [inserted] = await tx
          .insert(events)
          .values({ recipientId, status, attempt, reason, messageId })
          .returning({ id: events.id });
        if (state && inserted) await enforceReputation(tx, state, recipientId, inserted.id);
        if (status === "deferred") {
          const due = sql`now() + ${retrySeconds} * interval '1 second'`;
          await tx.update(outbox).set({ runAt: due, relayAt: due }).where(match);
        } else await tx.delete(outbox).where(match);
      });
    },
  };
}
