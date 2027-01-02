import { createHash, randomBytes } from "node:crypto";
import { resourceId, type ErrorCode, type Permission } from "@sendock/contracts";

export class SendockError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly hint?: string,
    readonly retryAfter?: number,
  ) {
    super(code);
  }
}

export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function generateCredential() {
  const token = `sd_${randomBytes(32).toString("base64url")}`;
  return { token, stored: { digest: digest(token), prefix: token.slice(0, 11) } };
}
export type Credential = ReturnType<typeof generateCredential>["stored"];
export type Context = { token: string };
export type Grant = {
  organizationId: string;
  keyId?: string;
  requireDomainKey?: boolean;
  permissions: Permission[];
  domainId?: string | null;
  expiresAt?: string | null;
};
export type Authenticate = (token: string) => Promise<Grant | null>;
export type Authorize = (grant: Readonly<Grant>, permission: Permission) => Promise<boolean>;

// A dashboard session proves identity, not organization membership. Resolve both on every call.
export function dashboardAuth<Subject>(
  authenticate: (token: string) => Promise<Subject | null>,
  membership: (subject: Subject) => Promise<Grant | null>,
): Authenticate {
  return async (token) => {
    const subject = await authenticate(token);
    return subject === null ? null : membership(subject);
  };
}

export type RequestLimiter = (grant: Readonly<Grant>) => Promise<number | null>;
export function access(auth: Authenticate, authorize?: Authorize, limit?: RequestLimiter) {
  return async ({ token }: Context, permission: Permission) => {
    const grant = token ? await auth(token) : null;
    if (
      !grant ||
      (grant.domainId != null && !resourceId.safeParse(grant.domainId).success) ||
      (grant.expiresAt != null && !(Date.parse(grant.expiresAt) > Date.now()))
    )
      throw new SendockError("unauthorized");
    const wait = await limit?.(grant);
    if (wait != null)
      throw new SendockError(
        "rate_limited",
        "Slow down and retry after the indicated interval.",
        Math.max(1, Math.ceil(wait)),
      );
    // Resolve the effective permission set, including for delegation.
    const permissions: Permission[] = [];
    for (const p of grant.permissions) {
      if (grant.domainId != null && p !== "emails:send" && p !== "marketing:send") continue;
      if (!authorize || (await authorize(grant, p))) permissions.push(p);
    }
    if (!permissions.includes(permission)) throw new SendockError("forbidden");
    return { ...grant, permissions };
  };
}
export type RequireAccess = ReturnType<typeof access>;

export function parse<T>(
  schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } },
  input: unknown,
  hint: string,
): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new SendockError("invalid_request", hint);
  return result.data;
}
export const idOf = (id: string) => parse(resourceId, id, "Use a valid resource UUID.");
export function found<T>(value: T | null | undefined): T {
  if (!value) throw new SendockError("not_found");
  return value;
}
export function page<T extends { id: string }>(rows: T[], limit: number) {
  const data = rows.slice(0, limit);
  return { data, nextCursor: rows.length > limit ? (data.at(-1)?.id ?? null) : null };
}
