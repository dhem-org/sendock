import { z } from "zod";
const id = z.uuid();
const str = z
  .string()
  .max(512)
  .refine((v) => v.isWellFormed() && !v.includes("\0"));
const name = str.trim().min(1).max(100);
const value = z.union([str, z.number(), z.boolean()]);
const fields = z
  .record(z.string().regex(/^[a-zA-Z][\w.-]{0,63}$/), value)
  .refine((v) => Object.keys(v).length <= 64);
export const contactInput = z.strictObject({
  email: z.email().max(254),
  firstName: str.optional(),
  lastName: str.optional(),
  tags: z.array(name).max(50).optional(),
  properties: fields.optional(),
  metadata: fields.optional(),
});
const status = z.enum(["pending", "subscribed", "unsubscribed"]);
const contact = contactInput.extend({
  id,
  status,
  createdAt: z.iso.datetime(),
  generation: z.int().optional(),
});
export const condition = z.discriminatedUnion("field", [
  z.strictObject({
    field: z.enum(["email", "firstName", "lastName"]),
    op: z.enum(["eq", "contains"]),
    value: str,
  }),
  z.strictObject({
    field: z.literal("property"),
    key: z.string().regex(/^[a-zA-Z][\w.-]{0,63}$/),
    op: z.enum(["eq", "gt", "lt"]),
    value,
  }),
  z.strictObject({ field: z.literal("tag"), value: name }),
  z.strictObject({ field: z.literal("audience"), value: id }),
  z.strictObject({ field: z.literal("status"), value: status }),
  z.strictObject({
    field: z.literal("createdAt"),
    op: z.enum(["gt", "lt"]),
    value: z.iso.datetime(),
  }),
]);
const join = z.enum(["and", "or"]);
export const segmentFilter = z.strictObject({
  join,
  groups: z
    .array(z.strictObject({ join, conditions: z.array(condition).min(1).max(10) }))
    .min(1)
    .max(10),
});
export const marketingQuery = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("list"),
    search: str.optional(),
    filter: segmentFilter.optional(),
    sort: z.enum(["email", "createdAt"]).optional(),
    direction: z.enum(["asc", "desc"]).optional(),
    cursor: str.optional(),
    limit: z.int().min(1).max(200).optional(),
  }),
  z.strictObject({ action: z.literal("detail"), id }),
  z.strictObject({ action: z.literal("overview") }),
]);
const ids = z.array(id).min(1).max(200);
export const marketingChange = z.discriminatedUnion("action", [
  z.strictObject({
    requestId: id.optional(),
    action: z.literal("upsert"),
    contacts: z.array(contactInput).min(1).max(200),
  }),
  z.strictObject({ requestId: id.optional(), action: z.literal("delete"), ids }),
  z.strictObject({
    requestId: id.optional(),
    action: z.literal("membership"),
    ids,
    audienceId: id,
    member: z.boolean(),
  }),
  z.strictObject({
    requestId: id.optional(),
    action: z.literal("audience"),
    id: id.optional(),
    name,
  }),
  z.strictObject({ requestId: id.optional(), action: z.literal("topic"), id: id.optional(), name }),
  z.strictObject({
    requestId: id.optional(),
    action: z.literal("segment"),
    id: id.optional(),
    name,
    filter: segmentFilter,
  }),
  z.strictObject({
    requestId: id.optional(),
    action: z.literal("remove"),
    kind: z.enum(["segment", "topic", "audience"]),
    id,
  }),
  z.strictObject({
    requestId: id.optional(),
    action: z.literal("consent"),
    id,
    status,
    source: name,
    evidence: str.trim().min(1),
    topicId: id.optional(),
  }),
  z.strictObject({
    requestId: id.optional(),
    action: z.literal("settings"),
    enabled: z.boolean(),
    sender: z.email().max(254).nullable(),
    monthlyLimit: z.int().nonnegative().max(2147483647).nullable(),
    reservation: z.int().nonnegative().max(2147483647),
  }),
]);
const item = z.object({ id, name });
export const marketingResult = z.object({
  contacts: z.array(contact).optional(),
  cursor: z.string().nullable().optional(),
  count: z.int().optional(),
  audiences: z.array(item.extend({ count: z.int() })).optional(),
  segments: z.array(item.extend({ filter: segmentFilter })).optional(),
  topics: z.array(item.extend({ subscribed: z.boolean().optional() })).optional(),
  history: z
    .array(
      z.object({
        status,
        source: str,
        evidence: str,
        createdAt: z.iso.datetime(),
        topicId: id.nullable(),
      }),
    )
    .optional(),
  settings: z
    .object({
      enabled: z.boolean(),
      sender: z.string().nullable(),
      monthlyLimit: z.int().nullable(),
      reservation: z.int(),
      configuredMonthlyLimit: z.int().nullable(),
      configuredReservation: z.int(),
      available: z.boolean(),
      contactLimit: z.int().nullable(),
      used: z.int(),
    })
    .optional(),
  confirmationUrl: z.string().optional(),
  id: id.optional(),
});
export type MarketingQuery = z.infer<typeof marketingQuery>;
export type MarketingChange = z.infer<typeof marketingChange>;
export type MarketingResult = z.infer<typeof marketingResult>;
export type SegmentFilter = z.infer<typeof segmentFilter>;
export type ContactInput = z.infer<typeof contactInput>;
