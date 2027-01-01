import type { ApiKey } from "@sendock/contracts";
import { type Authenticate, type KeyStore, SendockError } from "@sendock/core";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { activeDomain } from "./domains.js";
import { keys as k, domains } from "./schema.js";

const owned = (org: string, id: string) => and(eq(k.organizationId, org), eq(k.id, id));
const needsTouch = sql<boolean>`${k.lastUsedAt} is null or ${k.lastUsedAt} < now()-interval '5 minutes'`;
const usable = and(isNull(k.revokedAt), or(isNull(k.expiresAt), gt(k.expiresAt, sql`now()`)));

export function lookupKey(db: NodePgDatabase): Authenticate {
  return async (hash) => {
    const match = and(eq(k.digest, hash), usable);
    const [key] = await db
      .select({
        organizationId: k.organizationId,
        keyId: k.id,
        permissions: k.permissions,
        domainId: k.domainId,
        expiresAt: k.expiresAt,
        touch: needsTouch,
      })
      .from(k)
      .where(match);
    if (!key) return null;
    const { touch, expiresAt, ...grant } = key;
    if (touch) {
      await db.update(k).set({ lastUsedAt: sql`now()` }).where(and(match, needsTouch));
    }
    return { ...grant, expiresAt: expiresAt?.toISOString() ?? null };
  };
}

// Explicit whitelist: neither a database digest nor a future private column is an API field.
function view(row: typeof k.$inferSelect): ApiKey {
  const { id, name, prefix, permissions, domainId } = row;
  return {
    id,
    name,
    prefix,
    permissions,
    domainId,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
function changed(row: typeof k.$inferSelect | undefined) {
  if (!row)
    throw new SendockError("state_conflict", "The credential changed, expired or was revoked.");
  return view(row);
}

export function keyStore(db: NodePgDatabase): KeyStore {
  return {
    async create(organizationId, { domainId, permissions, name, expiresAt }, credential) {
      return db.transaction(async (tx) => {
        if (domainId) {
          const [domain] = await tx
            .select({ id: domains.id })
            .from(domains)
            .where(activeDomain(organizationId, domainId))
            .for("share");
          if (!domain) throw new SendockError("not_found");
        }
        const [row] = await tx
          .insert(k)
          .values({
            organizationId,
            name,
            permissions,
            domainId: domainId ?? null,
            expiresAt: expiresAt ? new Date(expiresAt) : null,
            ...credential,
          })
          .returning();
        return changed(row);
      });
    },
    async list(org, { after, limit }) {
      const rows = await db
        .select()
        .from(k)
        .where(and(eq(k.organizationId, org), after ? gt(k.id, after) : undefined))
        .orderBy(k.id)
        .limit(limit + 1);
      return rows.map(view);
    },
    async get(org, id) {
      const [row] = await db.select().from(k).where(owned(org, id));
      return row ? view(row) : null;
    },
    async rename(org, id, name) {
      const [row] = await db.update(k).set({ name }).where(owned(org, id)).returning();
      return changed(row);
    },
    async rotate(org, current, credential) {
      const [row] = await db
        .update(k)
        .set({ ...credential, lastUsedAt: null })
        .where(
          and(
            owned(org, current.id),
            usable,
            current.prefix ? eq(k.prefix, current.prefix) : isNull(k.prefix),
          ),
        )
        .returning();
      return changed(row);
    },
    async expire(org, id, expiresAt) {
      const [row] = await db
        .update(k)
        .set({ expiresAt })
        .where(and(owned(org, id), usable, or(isNull(k.expiresAt), gt(k.expiresAt, expiresAt))))
        .returning();
      return changed(row);
    },
    async revoke(org, id) {
      await db
        .update(k)
        .set({ revokedAt: sql`now()` })
        .where(and(owned(org, id), isNull(k.revokedAt)));
    },
  };
}
