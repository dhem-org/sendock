import { contactsStore } from "./contacts.js";
import { publicBase, admitMarketing } from "./marketing.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Email, RecipientStatus } from "@sendock/contracts";
import { type Database, SendockError } from "@sendock/core";
import { and, eq } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Pool } from "pg";
import { domains, emails, events, outbox, recipients, requests } from "./schema.js";
import { domainStore, eligible } from "./domains.js";
import { keyStore, lookupKey } from "./keys.js";
import { historyStore, blocks } from "./history.js";
import { webhookStore } from "./webhooks.js";
import { usageStore, allowed, sendingState, checkQuota } from "./usage.js";
import { dispatchStore } from "./dispatch.js";
import { type HostHooks, hostQuery } from "./host.js";

export type { HostHooks, HostQuery } from "./host.js";

export { retentionBatch } from "./retention.js";

const migrations = {
  migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
  migrationsSchema: "sendock",
};

// Refuse a newer, modified or incomplete migration chain. Load files once per
// runtime, never during library import or on each health probe.
export function schemaCheck() {
  const expected = readMigrationFiles(migrations);
  return async (db: Pick<Pool, "query">, allowPending = false) => {
    const { rows } = await db.query<{ hash: string; created_at: string }>(
      "SELECT hash, created_at FROM sendock.__drizzle_migrations ORDER BY created_at",
    );
    if (
      (!allowPending && rows.length !== expected.length) ||
      rows.some(
        (row, i) =>
          row.hash !== expected[i]?.hash || Number(row.created_at) !== expected[i]?.folderMillis,
      )
    )
      throw new Error("Incompatible migration history");
  };
}

export async function migrateDatabase(pool: Pool) {
  const check = schemaCheck();
  const client = await pool.connect();
  try {
    // Drizzle reads the latest migration before starting its transaction.
    await client.query("SELECT pg_advisory_lock(hashtext('sendock.migrate'))");
    const { rows } = await client.query(
      "SELECT to_regclass('sendock.__drizzle_migrations') AS ledger",
    );
    if (rows[0].ledger) await check(client, true);
    await migrate(drizzle(client), migrations);
    await check(client);
  } finally {
    client.release(true); // Drop the session and its advisory lock, even after a failed migration.
  }
}

function overall(first: RecipientStatus, states: RecipientStatus[]): Email["status"] {
  if (states.every((state) => state === first)) return first;
  return states.some((s) => s === "accepted" || s === "submitting" || s === "deferred")
    ? "processing"
    : "partial";
}

// Optional synchronous host ceiling. Keep it pure: called under transaction
// locks at admission and immediately before handoff, never for replays.
export type SendingRule = (
  recipient: Readonly<{
    organizationId: string;
    from: string;
    to: string;
    classification: "transactional" | "marketing";
  }>,
) => boolean;
export function postgresDatabase(
  pool: Pool,
  {
    sendingRule,
    marketingUrl,
  }: { sendingRule?: SendingRule; marketingUrl?: string | undefined } = {},
  hooks: HostHooks = {},
): Database {
  const db = drizzle(pool);
  const url = publicBase(marketingUrl);
  return {
    domains: domainStore(db, hooks.domain),
    history: historyStore(db),
    keys: keyStore(db),
    usage: usageStore(db),
    webhooks: webhookStore(db),
    findKey: lookupKey(db),
    contacts: contactsStore(db, hooks, url),
    ...dispatchStore(db, sendingRule, hooks, url),
    async accept(organizationId, message, request, domainId, policy) {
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
            if (domainId) {
              const [allowed] = await tx
                .select({ id: emails.id })
                .from(emails)
                .where(
                  and(
                    eq(emails.id, prior.emailId),
                    eq(emails.organizationId, organizationId),
                    eq(emails.domainId, domainId),
                  ),
                );
              if (!allowed) throw new SendockError("forbidden");
            }
            return { id: prior.emailId, replayed: true };
          }
        }
        const domain = message.from.slice(message.from.lastIndexOf("@") + 1).toLowerCase();
        const [sender] = await tx
          .select()
          .from(domains)
          .where(
            and(
              eligible(organizationId, domain, policy),
              domainId ? eq(domains.id, domainId) : undefined,
            ),
          )
          .for("share");
        if (!sender)
          throw new SendockError(
            "forbidden",
            "Check exact sender domain, key scope, verification, state and provider requirements.",
          );
        const {
          to,
          classification = "transactional",
          topicId,
          from,
          subject,
          text,
          html,
        } = message;
        if (
          (classification !== "transactional" && classification !== "marketing") ||
          (classification !== "marketing" && topicId !== undefined) ||
          new Set(to.map((v) => v.toLowerCase())).size !== to.length ||
          !to.length ||
          to.length > 50
        )
          throw new SendockError("invalid_request");
        const state = await sendingState(tx, organizationId, "no key update");
        if (state.suspended)
          throw new SendockError("sending_suspended", "Contact your sending administrator.");
        if (to.some((address) => !allowed(state.policy, address)))
          throw new SendockError(
            "sandbox_restricted",
            "Sandbox requires every recipient to be allowlisted.",
          );
        if (
          sendingRule &&
          to.some(
            (address) =>
              sendingRule({ organizationId, from: message.from, to: address, classification }) !==
              true,
          )
        )
          throw new SendockError("forbidden", "Recipient denied by host sending policy.");
        const denied = await blocks(tx, organizationId, to);
        const eligibleCount = to.length - denied.size;
        await checkQuota(tx, organizationId, state.policy, eligibleCount);
        const marketing =
          classification === "marketing"
            ? await admitMarketing(
                tx,
                organizationId,
                message,
                state.policy,
                eligibleCount,
                hooks,
                url,
              )
            : undefined;
        await hooks.intake?.(hostQuery(tx), organizationId, eligibleCount, classification);
        await tx.insert(emails).values({
          sendingGeneration: state.sendingGeneration,
          id,
          organizationId,
          classification,
          topicId,
          from,
          subject,
          text,
          html,
          marketingGeneration: marketing?.generation,
          domainId: sender.id,
          domainGeneration: sender.generation,
        });
        const rows = await tx
          .insert(recipients)
          .values(
            to.map((address, position) => {
              const reason = denied.get(address.toLowerCase());
              return {
                emailId: id,
                contactId: marketing?.targets[position]?.id,
                consentGeneration: marketing?.targets[position]?.generation,
                position,
                address,
                status: reason ? ("suppressed" as const) : ("accepted" as const),
                reason,
              };
            }),
          )
          .returning({
            recipientId: recipients.id,
            status: recipients.status,
            reason: recipients.reason,
          });
        await tx.insert(events).values(rows.map((row) => ({ ...row, attempt: 0 })));
        const jobs = rows
          .filter((row) => row.status === "accepted")
          .map(({ recipientId }) => ({ recipientId, classification }));
        if (jobs.length) await tx.insert(outbox).values(jobs);
        return { id, replayed: false };
      });
    },
    async get(organizationId, id) {
      const rows = await db
        .select({
          from: emails.from,
          subject: emails.subject,
          classification: emails.classification,
          topicId: emails.topicId,
          createdAt: emails.createdAt,
          recipient: {
            id: recipients.id,
            reason: recipients.reason,
            messageId: recipients.messageId,
            updatedAt: recipients.updatedAt,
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
        classification: first.classification,
        topicId: first.topicId,
        createdAt: first.createdAt.toISOString(),
        status: overall(
          first.recipient.status,
          rows.map((row) => row.recipient.status),
        ),
        recipients: rows.map(({ recipient }) => ({
          ...recipient,
          updatedAt: recipient.updatedAt.toISOString(),
        })),
      };
    },
  };
}
