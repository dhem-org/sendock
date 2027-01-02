import { randomBytes } from "node:crypto";
import { digest, SendockError, type Grant, type Permission } from "@sendock/core";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { teamRole as roles } from "@sendock/contracts";

// Providers authenticate this subject and verify its email before invoking the service.
export type Identity = {
  issuer: string;
  subject: string;
  email: string;
  name: string;
  fresh: boolean;
};
export type Role = z.infer<typeof roles>;
const teamRoles = roles.exclude(["owner"]);
const ranks: Record<Role, number> = { owner: 3, admin: 2, developer: 1, viewer: 0 };
const viewer: Permission[] = ["emails:read", "usage:read"];
const developer: Permission[] = [...viewer, "emails:send", "domains:manage", "keys:manage"];
const admin: Permission[] = [
  ...developer,
  "marketing:send",
  "contacts:read",
  "contacts:write",
  "marketing:manage",
  "domains:provision",
  "webhooks:manage",
  "suppressions:manage",
];
const permissions: Record<Role, readonly Permission[]> = { owner: admin, admin, developer, viewer };
const id = z.uuid();
const address = z.string().trim().toLowerCase().pipe(z.email().max(254));
const tokenFormat = z.base64url().length(43);
const orgName = z.string().trim().min(1).max(80);
const profile = z
  .object({
    issuer: z.string().min(1).max(1024),
    subject: z.string().min(1).max(512),
    email: address,
    name: z.string().trim().max(512),
  })
  .refine(({ issuer, subject }) => Buffer.byteLength(issuer) + Buffer.byteLength(subject) <= 2048);
const progressInput = z.strictObject({
  dismissed: z.boolean().optional(),
  lastEmailId: id.optional(),
});

type Query = Pick<PoolClient, "query">;
type User = { id: string; email: string; name: string };
type Member = User & { role: Role };
type Invitation = { id: string; email: string; role: Role; expiresAt: string };
type InvitationRow = Omit<Invitation, "expiresAt"> & { expiresAt: Date };
type Org = { id: string; name: string; role: Role; dismissed: boolean; lastEmailId: string | null };
type TeamGrant = Grant & { role: Role };

function validate<T>(schema: z.ZodType<T>, value: unknown, hint: string) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new SendockError("invalid_request", hint);
  return parsed.data;
}
const uuid = (value: string) => validate(id, value, "Use a valid resource UUID.").toLowerCase();

async function transaction<T>(pool: Pool, run: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function roleOf(db: Query, userId: string, orgId: string) {
  const result = await db.query<{ role: Role }>(
    "SELECT role FROM sendock.memberships WHERE organization_id=$1 AND user_id=$2",
    [orgId, userId],
  );
  return result.rows[0]?.role;
}

async function lockOrg(db: Query, orgId: string) {
  // All team changes take the same lock before inspecting authority or membership.
  const org = await db.query("SELECT 1 FROM sendock.organizations WHERE id=$1 FOR NO KEY UPDATE", [
    orgId,
  ]);
  if (!org.rowCount) throw new SendockError("not_found");
}

function canAssign(actor: Role, target: Role) {
  return ranks[actor] >= ranks.admin && ranks[actor] > ranks[target];
}

function requireAssignable(actor: Role, target: Role) {
  if (!canAssign(actor, target)) throw new SendockError("forbidden");
}

async function closeIssuedInvitations(db: Query, userId: string, orgId: string) {
  await db.query(
    `UPDATE sendock.invitations SET closed_at=clock_timestamp()
     WHERE organization_id=$1 AND invited_by=$2 AND closed_at IS NULL`,
    [orgId, userId],
  );
}

const activeInvitation = `i.closed_at IS NULL AND i.expires_at > clock_timestamp() AND (
  (i.role='owner' AND NOT EXISTS (
    SELECT 1 FROM sendock.memberships m WHERE m.organization_id=i.organization_id AND m.role='owner'
  )) OR EXISTS (
    SELECT 1 FROM sendock.memberships m WHERE m.organization_id=i.organization_id AND m.user_id=i.invited_by
      AND (m.role='owner' OR (m.role='admin' AND i.role IN ('developer','viewer')))
  )
)`;

export type TeamHooks = {
  created?: (db: Query, organizationId: string, userId: string) => Promise<void>;
  member?: (db: Query, organizationId: string) => Promise<void>;
};

export function teams(pool: Pool, allowCreate: boolean, hooks: TeamHooks = {}) {
  function withMember<T>(
    userId: string,
    orgId: string,
    run: (db: Query, role: Role) => Promise<T>,
  ) {
    uuid(userId);
    uuid(orgId);
    return transaction(pool, async (db) => {
      // Reject foreign org IDs without acquiring locks; recheck under the lock.
      if (!(await roleOf(db, userId, orgId))) throw new SendockError("not_found");
      await lockOrg(db, orgId);
      const role = await roleOf(db, userId, orgId);
      if (!role) throw new SendockError("not_found");
      return run(db, role);
    });
  }

  return {
    allowCreate,
    async user(identity: Identity): Promise<User> {
      const {
        issuer,
        subject,
        email,
        name: rawName,
      } = validate(profile, identity, "Invalid provider identity.");
      const name = rawName || email;
      const matching = await pool.query<User>(
        "SELECT id,email,name FROM sendock.dashboard_users WHERE issuer=$1 AND subject=$2",
        [issuer, subject],
      );
      const current = matching.rows[0];
      if (current && current.email === email && current.name === name) return current;
      const result = await pool.query<User>(
        `INSERT INTO sendock.dashboard_users AS u (issuer,subject,email,name) VALUES ($1,$2,$3,$4)
         ON CONFLICT (issuer,subject) DO UPDATE SET email=excluded.email,name=excluded.name
         RETURNING u.id,u.email,u.name`,
        [issuer, subject, email, name],
      );
      const user = result.rows[0];
      if (!user) throw new SendockError("internal_error");
      return user;
    },

    async list(userId: string): Promise<Array<Org & { permissions: Permission[] }>> {
      const result = await pool.query<Org>(
        `SELECT o.id,o.name,m.role,m.onboarding_dismissed AS dismissed,m.last_email_id AS "lastEmailId"
         FROM sendock.memberships m JOIN sendock.organizations o ON o.id=m.organization_id
         WHERE m.user_id=$1 ORDER BY o.name,o.id`,
        [uuid(userId)],
      );
      return result.rows.map((row) => ({ ...row, permissions: [...permissions[row.role]] }));
    },

    async grant(userId: string, orgId: string): Promise<TeamGrant | null> {
      const organizationId = uuid(orgId);
      const role = await roleOf(pool, uuid(userId), organizationId);
      return role
        ? {
            organizationId,
            role,
            ...(role === "developer" ? { requireDomainKey: true } : {}),
            permissions: [...permissions[role]],
          }
        : null;
    },

    async create(userId: string, name: string): Promise<{ id: string }> {
      if (!allowCreate)
        throw new SendockError(
          "forbidden",
          "Organization creation is disabled on this installation.",
        );
      uuid(userId);
      const value = validate(orgName, name, "Provide an organization name of 1–80 characters.");
      return transaction(pool, async (db) => {
        const result = await db.query<{ id: string }>(
          "INSERT INTO sendock.organizations(name) VALUES ($1) RETURNING id",
          [value],
        );
        const org = result.rows[0];
        if (!org) throw new SendockError("internal_error");
        await db.query(
          "INSERT INTO sendock.memberships(organization_id,user_id,role) VALUES ($1,$2,'owner')",
          [org.id, userId],
        );
        await hooks.created?.(db, org.id, userId);
        return org;
      });
    },

    async members(
      userId: string,
      orgId: string,
    ): Promise<{ members: Member[]; invitations: Invitation[] }> {
      return withMember(userId, orgId, async (db, role) => {
        const members = await db.query<Member>(
          `SELECT u.id,u.email,u.name,m.role FROM sendock.memberships m JOIN sendock.dashboard_users u ON u.id=m.user_id
           WHERE m.organization_id=$1 ORDER BY u.name,u.id`,
          [orgId],
        );
        if (ranks[role] < ranks.admin) return { members: members.rows, invitations: [] };
        const invitations = await db.query<InvitationRow>(
          `SELECT i.id,i.email,i.role,i.expires_at AS "expiresAt" FROM sendock.invitations i
           WHERE i.organization_id=$1 AND i.role<>'owner' AND ${activeInvitation} ORDER BY i.expires_at,i.id`,
          [orgId],
        );
        return {
          members: members.rows,
          invitations: invitations.rows.map((row) => ({
            ...row,
            expiresAt: row.expiresAt.toISOString(),
          })),
        };
      });
    },

    async invite(
      userId: string,
      orgId: string,
      email: string,
      role: Role,
    ): Promise<{ token: string; email: string }> {
      const requested = validate(teamRoles, role, "Choose admin, developer or viewer.");
      const targetEmail = validate(address, email, "Provide a valid email address.");
      return withMember(userId, orgId, async (db, actor) => {
        requireAssignable(actor, requested);
        const current = await db.query(
          `SELECT 1 FROM sendock.memberships m JOIN sendock.dashboard_users u ON u.id=m.user_id
           WHERE m.organization_id=$1 AND u.email=$2`,
          [orgId, targetEmail],
        );
        if (current.rowCount)
          throw new SendockError("state_conflict", "This person is already a member.");
        // Serialize this actor across organizations as well as this organization across actors.
        await db.query("SELECT 1 FROM sendock.dashboard_users WHERE id=$1 FOR NO KEY UPDATE", [
          userId,
        ]);
        const limit = await db.query(
          `SELECT 1 WHERE EXISTS (
            SELECT 1 FROM sendock.invitations WHERE organization_id=$1 AND invited_by IS NOT NULL
            AND created_at > now()-interval '1 hour' OFFSET 49
          ) OR EXISTS (
            SELECT 1 FROM sendock.invitations WHERE invited_by=$2
            AND created_at > now()-interval '1 hour' OFFSET 49
          )`,
          [orgId, userId],
        );
        if (limit.rowCount)
          throw new SendockError("rate_limited", "Invitation limit reached. Try again later.");
        const existing = await db.query<{ id: string; role: Role; expired: boolean }>(
          `SELECT id,role,expires_at <= clock_timestamp() AS expired FROM sendock.invitations
           WHERE organization_id=$1 AND email=$2 AND closed_at IS NULL`,
          [orgId, targetEmail],
        );
        const previous = existing.rows[0];
        if (previous) {
          if (!previous.expired) requireAssignable(actor, previous.role);
          await db.query("UPDATE sendock.invitations SET closed_at=clock_timestamp() WHERE id=$1", [
            previous.id,
          ]);
        }
        const token = randomBytes(32).toString("base64url");
        await db.query(
          `INSERT INTO sendock.invitations(organization_id,email,role,token_digest,invited_by,expires_at)
           VALUES ($1,$2,$3,$4,$5,clock_timestamp() + interval '7 days')`,
          [orgId, targetEmail, requested, digest(token), userId],
        );
        return { token, email: targetEmail };
      });
    },

    async cancel(userId: string, orgId: string, invitationId: string): Promise<void> {
      uuid(invitationId);
      return withMember(userId, orgId, async (db, actor) => {
        if (ranks[actor] < ranks.admin) throw new SendockError("forbidden");
        const result = await db.query<{ role: Role }>(
          `SELECT role FROM sendock.invitations WHERE organization_id=$1 AND id=$2
           AND closed_at IS NULL AND role<>'owner'`,
          [orgId, invitationId],
        );
        const invitation = result.rows[0];
        if (!invitation) throw new SendockError("not_found");
        requireAssignable(actor, invitation.role);
        await db.query("UPDATE sendock.invitations SET closed_at=clock_timestamp() WHERE id=$1", [
          invitationId,
        ]);
      });
    },

    async change(
      userId: string,
      orgId: string,
      targetUserId: string,
      role: Role | null,
    ): Promise<void> {
      uuid(targetUserId);
      const requested =
        role === null ? null : validate(teamRoles, role, "Choose admin, developer or viewer.");
      return withMember(userId, orgId, async (db, actor) => {
        if (ranks[actor] < ranks.admin) throw new SendockError("forbidden");
        const current = await roleOf(db, targetUserId, orgId);
        if (!current) throw new SendockError("not_found");
        requireAssignable(actor, current);
        if (requested) requireAssignable(actor, requested);
        if (current === requested) return;
        if (requested) {
          await db.query(
            "UPDATE sendock.memberships SET role=$3 WHERE organization_id=$1 AND user_id=$2",
            [orgId, targetUserId, requested],
          );
        } else {
          await db.query(
            "DELETE FROM sendock.memberships WHERE organization_id=$1 AND user_id=$2",
            [orgId, targetUserId],
          );
        }
        await closeIssuedInvitations(db, targetUserId, orgId);
      });
    },

    async transfer(
      userId: string,
      orgId: string,
      targetUserId: string,
      fresh: boolean,
    ): Promise<void> {
      const target = uuid(targetUserId);
      return withMember(userId, orgId, async (db, actor) => {
        if (actor !== "owner" || fresh !== true)
          throw new SendockError("forbidden", "Sign in again as the owner to transfer ownership.");
        if (userId.toLowerCase() === target)
          throw new SendockError("invalid_request", "Choose another organization member.");
        if (!(await roleOf(db, targetUserId, orgId))) throw new SendockError("not_found");
        await db.query(
          "UPDATE sendock.memberships SET role='admin' WHERE organization_id=$1 AND user_id=$2",
          [orgId, userId],
        );
        await db.query(
          "UPDATE sendock.memberships SET role='owner' WHERE organization_id=$1 AND user_id=$2",
          [orgId, targetUserId],
        );
        await closeIssuedInvitations(db, userId, orgId);
      });
    },

    async accept(user: User, token: string): Promise<{ id: string }> {
      const userId = uuid(user.id);
      if (!tokenFormat.safeParse(token).success) throw new SendockError("not_found");
      const hash = digest(token);
      return transaction(pool, async (db) => {
        const candidate = await db.query<{ organizationId: string }>(
          `SELECT i.organization_id AS "organizationId" FROM sendock.invitations i
           JOIN sendock.dashboard_users u ON u.id=$2 AND u.email=i.email AND i.email=$3
           WHERE i.token_digest=$1 AND ${activeInvitation}`,
          [hash, userId, user.email],
        );
        const orgId = candidate.rows[0]?.organizationId;
        if (!orgId) throw new SendockError("not_found");
        await lockOrg(db, orgId);
        const result = await db.query<{ id: string; role: Role }>(
          `SELECT i.id,i.role FROM sendock.invitations i JOIN sendock.dashboard_users u ON u.id=$3 AND u.email=i.email AND i.email=$4
           WHERE i.token_digest=$1 AND i.organization_id=$2 AND ${activeInvitation} FOR SHARE OF u`,
          [hash, orgId, userId, user.email],
        );
        const invitation = result.rows[0];
        if (!invitation) throw new SendockError("not_found");
        // Initial operator-issued ownership must remain recoverable at capacity.
        if (invitation.role !== "owner") await hooks.member?.(db, orgId);
        const accepted = await db.query(
          `INSERT INTO sendock.memberships(organization_id,user_id,role) VALUES ($1,$2,$3)
           ON CONFLICT (organization_id,user_id) DO UPDATE SET role=excluded.role WHERE excluded.role='owner'`,
          [orgId, userId, invitation.role],
        );
        if (!accepted.rowCount)
          throw new SendockError(
            "state_conflict",
            "You are already a member of this organization.",
          );
        await db.query("UPDATE sendock.invitations SET closed_at=clock_timestamp() WHERE id=$1", [
          invitation.id,
        ]);
        return { id: orgId };
      });
    },

    async canRegister(email: string, token: string, setupOnly = false): Promise<boolean> {
      const target = address.safeParse(email);
      if (!target.success || !tokenFormat.safeParse(token).success) return false;
      const result = await pool.query(
        `SELECT 1 FROM sendock.invitations i WHERE i.token_digest=$1 AND i.email=$2
         AND (NOT $3::boolean OR i.role='owner') AND ${activeInvitation}`,
        [digest(token), target.data, setupOnly],
      );
      return result.rowCount === 1;
    },

    async progress(
      userId: string,
      orgId: string,
      input: { dismissed?: boolean; lastEmailId?: string },
    ): Promise<void> {
      const { dismissed, lastEmailId } = validate(
        progressInput,
        input,
        "Provide valid onboarding progress.",
      );
      if (dismissed === undefined && lastEmailId === undefined)
        throw new SendockError("invalid_request", "Provide an onboarding change.");
      return withMember(userId, orgId, async (db, role) => {
        if (lastEmailId && !permissions[role].includes("emails:send"))
          throw new SendockError("forbidden");
        const result = await db.query(
          `UPDATE sendock.memberships SET onboarding_dismissed=coalesce($3,onboarding_dismissed),
           last_email_id=coalesce($4,last_email_id) WHERE organization_id=$1 AND user_id=$2
           AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM sendock.emails WHERE organization_id=$1 AND id=$4))`,
          [orgId, userId, dismissed ?? null, lastEmailId ?? null],
        );
        if (!result.rowCount) throw new SendockError("not_found");
      });
    },
  };
}
