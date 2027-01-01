import type { Domain } from "@sendock/contracts";
import { type DomainStore, SendockError } from "@sendock/core";
import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { domains as d } from "./schema.js";
import { type HostHooks, hostQuery } from "./host.js";
import { sendingState } from "./usage.js";

export const activeDomain = (org: string, id: string) =>
  and(eq(d.organizationId, org), eq(d.id, id), isNull(d.deletedAt));
export const eligible = (org: string, name: string, policy?: string) =>
  and(
    eq(d.organizationId, org),
    eq(d.name, name),
    isNull(d.deletedAt),
    eq(d.state, "enabled"),
    isNotNull(d.verifiedAt),
    policy
      ? and(eq(d.providerPolicy, policy), eq(d.providerReady, true))
      : and(isNull(d.providerPolicy), sql`${d.providerReady} IS NOT FALSE`),
  );

function view(row: typeof d.$inferSelect): Domain {
  return {
    id: row.id,
    name: row.name,
    state: row.state,
    challenge: { type: "TXT", name: `_sendock.${row.name}`, expected: row.challenge },
    ownership: row.verifiedAt ? "verified" : "pending",
    providerReady: row.providerReady,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function changed(row: typeof d.$inferSelect | undefined) {
  if (!row)
    throw new SendockError("state_conflict", "The domain changed. Fetch it again before retrying.");
  return view(row);
}

export function domainStore(db: NodePgDatabase, register?: HostHooks["domain"]): DomainStore {
  const next = sql`${d.revision}+1`;
  const version = (org: string, id: string, revision: number) =>
    and(activeDomain(org, id), eq(d.revision, revision));
  return {
    async register(organizationId, name, challenge, providerReady) {
      const insert = async (tx: NodePgDatabase) => {
        const [row] = await tx
          .insert(d)
          .values({ organizationId, name, challenge, providerReady })
          .onConflictDoNothing()
          .returning();
        if (!row)
          throw new SendockError(
            "domain_conflict",
            "This domain is already registered in your organization.",
          );
        return view(row);
      };
      if (!register) return insert(db);
      return db.transaction(async (tx) => {
        await sendingState(tx, organizationId, "no key update");
        await register(hostQuery(tx), organizationId);
        return insert(tx);
      });
    },
    async get(org, id) {
      const [row] = await db.select().from(d).where(activeDomain(org, id));
      return row ? { domain: view(row), revision: row.revision } : null;
    },
    async list(org, { after, limit }) {
      const rows = await db
        .select()
        .from(d)
        .where(
          and(eq(d.organizationId, org), isNull(d.deletedAt), after ? gt(d.id, after) : undefined),
        )
        .orderBy(d.id)
        .limit(limit + 1);
      return rows.map(view);
    },
    async change(org, id, revision, state) {
      const [row] = await db
        .update(d)
        .set({
          ...(state === "deleted" ? { deletedAt: sql`now()` } : { state }),
          revision: next,
          // Re-enabling must not resurrect previously queued mail.
          generation: state === "enabled" ? d.generation : sql`${d.generation}+1`,
        })
        .where(version(org, id, revision))
        .returning();
      return changed(row);
    },
    async verify(org, id, revision, status, providerReady, policy) {
      const lost = status === "incorrect" || status === "missing";
      try {
        const [row] = await db
          .update(d)
          .set({
            verifiedAt: lost ? null : status === "match" ? sql`now()` : d.verifiedAt,
            providerReady,
            providerPolicy: policy ?? null,
            revision: next,
            generation:
              lost || providerReady === false
                ? sql`${d.generation}+1`
                : sql`${d.generation}+ CASE WHEN ${d.providerPolicy} IS DISTINCT FROM ${policy ?? null} THEN 1 ELSE 0 END`,
          })
          .where(and(version(org, id, revision), policy ? undefined : isNull(d.providerPolicy)))
          .returning();
        return changed(row);
      } catch (error) {
        const cause = error instanceof Error ? error.cause : null;
        if (
          cause &&
          typeof cause === "object" &&
          "constraint" in cause &&
          cause.constraint === "domains_owner"
        )
          throw new SendockError(
            "domain_conflict",
            "Another organization already owns this domain. Release that registration first.",
          );
        throw error;
      }
    },
  };
}
