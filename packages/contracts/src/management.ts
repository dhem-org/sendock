import { z } from "zod";

export const resourceId = z.uuid().toLowerCase();
export const pageQuery = z.strictObject({
  after: resourceId.optional(),
  limit: z
    .union([
      z
        .string()
        .regex(/^(?:[1-9]\d?|100)$/)
        .transform(Number),
      z.number(),
    ])
    .pipe(z.int().min(1).max(100))
    .default(20),
});
export type PageQuery = z.output<typeof pageQuery>;
export type ListInput = z.input<typeof pageQuery>;

const time = z.iso.datetime({ offset: true });
export const registerDomain = z.strictObject({
  name: z.string().min(1).max(1024).describe("Exact DNS name, not a URL or wildcard"),
});
export const domainState = z.enum(["enabled", "disabled", "suspended"]);
export const updateDomain = z.strictObject({ state: domainState });
export const dnsRecord = z.object({
  type: z.enum(["TXT", "CNAME", "MX"]),
  name: z.string(),
  expected: z.string(),
});
export const dnsResult = dnsRecord.extend({
  actual: z.array(z.string()),
  status: z.enum(["match", "missing", "incorrect", "temporary_failure"]),
  message: z.string(),
});
export const domain = z.object({
  id: resourceId,
  name: z.string(),
  state: domainState,
  ownership: z.enum(["pending", "verified"]),
  challenge: dnsRecord,
  providerReady: z.boolean().nullable().describe("null when no provider DNS requirements apply"),
  verifiedAt: time.nullable(),
  createdAt: time,
});
export const verification = z.object({
  domain,
  ownership: dnsResult,
  provider: z.array(dnsResult),
  providerMessage: z.string().optional(),
});
export type Domain = z.infer<typeof domain>;
export type DnsResult = z.infer<typeof dnsResult>;
export type RegisterDomain = z.input<typeof registerDomain>;
export type UpdateDomain = z.input<typeof updateDomain>;

export const permission = z.enum([
  "emails:send",
  "marketing:send",
  "contacts:read",
  "contacts:write",
  "marketing:manage",
  "emails:read",
  "domains:manage",
  "domains:suspend",
  "keys:manage",
  "suppressions:manage",
  "domains:provision",
  "usage:read",
  "webhooks:manage",
]);
export type Permission = z.infer<typeof permission>;
const keyName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((s) => s.isWellFormed() && !/[\p{Cc}]/u.test(s));
export const renameKey = z.strictObject({ name: keyName });
export const createKey = renameKey.extend({
  permissions: z
    .array(permission)
    .min(1)
    .max(permission.options.length)
    .refine((p) => new Set(p).size === p.length)
    .meta({ uniqueItems: true }),
  domainId: resourceId.optional().describe("Only for sending-only credentials"),
  expiresAt: time.optional(),
});
export type CreateKey = z.input<typeof createKey>;
export type RenameKey = z.input<typeof renameKey>;
export const apiKey = z.object({
  id: resourceId,
  name: keyName,
  prefix: z.string().nullable(),
  permissions: z.array(permission),
  domainId: resourceId.nullable(),
  expiresAt: time.nullable(),
  lastUsedAt: time.nullable(),
  revokedAt: time.nullable(),
  createdAt: time,
});
export type ApiKey = z.infer<typeof apiKey>;
export const issuedKey = apiKey.extend({
  token: z.string().describe("Only returned on issue or rotation"),
});
export const domainPage = z.object({ data: z.array(domain), nextCursor: resourceId.nullable() });
export const keyPage = z.object({ data: z.array(apiKey), nextCursor: resourceId.nullable() });
