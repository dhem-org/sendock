import { z } from "zod";
import { createKey, permission, resourceId } from "./management.js";

const url = z.url({ protocol: /^https?$/ }).refine((v) => {
  const u = new URL(v);
  return (
    !u.username &&
    !u.password &&
    !u.search &&
    !u.hash &&
    (u.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
  );
});
export const registration = z.enum(["closed", "invite", "public"]);
export const dashboardConfig = z.strictObject({
  apiBase: url,
  auth: z.discriminatedUnion("mode", [
    z.strictObject({ mode: z.literal("standalone"), registration, github: z.boolean() }),
    z.strictObject({
      mode: z.literal("logto"),
      endpoint: url,
      appId: z.string().min(1),
      resource: z.string().min(1),
      scopes: z.array(z.string().regex(/^\S+$/)).min(1),
    }),
    z.strictObject({ mode: z.literal("host"), login: url, logout: url }),
  ]),
});
export type DashboardConfig = z.infer<typeof dashboardConfig>;
export const teamRole = z.enum(["owner", "admin", "developer", "viewer"]);
const user = z.object({ id: resourceId, email: z.email(), name: z.string() });
export const organization = z.object({
  id: resourceId,
  name: z.string(),
  role: teamRole,
  permissions: z.array(permission),
  dismissed: z.boolean(),
  lastEmailId: resourceId.nullable(),
});
export const dashboardSession = z.object({
  user,
  organizations: z.array(organization),
  allowCreate: z.boolean(),
  provider: z.object({ kind: z.enum(["smtp", "ses"]), mailpit: z.boolean() }),
});
export type DashboardSession = z.infer<typeof dashboardSession>;
export type Organization = z.infer<typeof organization>;
export const team = z.object({
  members: z.array(user.extend({ role: teamRole })),
  invitations: z.array(
    z.object({ id: resourceId, email: z.email(), role: teamRole, expiresAt: z.iso.datetime() }),
  ),
});
export type Team = z.infer<typeof team>;
export const newOrganization = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\p{Cc}]+$/u),
});
export const invitation = z.strictObject({
  email: z.email().max(254),
  role: teamRole.exclude(["owner"]),
});
export const acceptInvitation = z.strictObject({ token: z.string().min(32).max(256) });
export const memberRole = invitation.pick({ role: true });
export const sendingKey = createKey.extend({
  domainId: resourceId,
  permissions: z.tuple([z.literal("emails:send")]),
});
export const onboarding = z.strictObject({ dismissed: z.boolean() });
