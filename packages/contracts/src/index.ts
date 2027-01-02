import { z } from "zod";

export * from "./dashboard.js";
export * from "./marketing.js";
export * from "./management.js";
export * from "./usage.js";
export * from "./webhooks.js";

import { pageQuery, resourceId } from "./management.js";
import { webhookEvent } from "./webhooks.js";

const address = z
  .email({
    pattern:
      /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:[A-Za-z]{2,63}|[Xx][Nn]--[A-Za-z0-9-]{1,58}[A-Za-z0-9])$/,
  })
  .max(254)
  .refine((value) => value.indexOf("@") <= 64);
const validText = (value: string) => !value.includes("\0") && value.isWellFormed();
const body = z.string().min(1).max(100_000).refine(validText);
const headers = {
  classification: z.enum(["transactional", "marketing"]).optional(),
  topicId: z.uuid().optional(),
  from: address,
  to: z.union([
    address,
    z
      .array(address)
      .min(1)
      .max(50)
      .refine((list) => new Set(list.map((a) => a.toLowerCase())).size === list.length)
      .meta({ uniqueItems: true }),
  ]),
  subject: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^\r\n]+$/u)
    .refine(validText),
};
export const sendEmail = z
  .union([
    z.strictObject({ ...headers, text: body, html: body.optional() }),
    z.strictObject({ ...headers, html: body }),
  ])
  .refine((v) => v.topicId === undefined || v.classification === "marketing");
export const testEmail = z.strictObject({
  from: address,
  to: address,
  subject: headers.subject.trim().min(1),
  text: body.trim().min(1),
});
export const idempotencyKey = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
export const emailId = z.uuid();
export const acceptance = z.object({ id: emailId });
export const recipientStates = [
  "accepted",
  "submitting",
  "deferred",
  "submitted",
  "failed",
  "unknown",
  "delivered",
  "bounced",
  "complained",
  "rejected",
  "suppressed",
] as const;
export const recipientStatus = z.enum(recipientStates);
export const emailStatus = z.enum([...recipientStatus.options, "processing", "partial"]);
export const deliveryReason = z.enum([
  "throttled",
  "provider_rejected",
  "provider_configuration",
  "ambiguous",
  "permanent_failure",
  "not_spam",
  "hard_bounce",
  "soft_bounce",
  "undetermined_bounce",
  "complaint",
  "provider_suppressed",
  "provider_delay",
  "rendering_failure",
  "domain_ineligible",
  "policy_ineligible",
  "manual",
  "retry_exhausted",
  "temporary_failure",
  "handoff_expired",
]);
const envelope = {
  version: z.literal(1),
  id: resourceId,
  timestamp: z.iso.datetime({ offset: true }),
};
export const webhookPayload = z.union([
  z.object({
    ...envelope,
    type: webhookEvent,
    data: z.object({
      emailId,
      recipientId: resourceId,
      attempt: z.int().nonnegative(),
      source: z.enum(["sendock", "provider"]),
      reason: deliveryReason.nullable(),
    }),
  }),
  z.object({ ...envelope, type: z.literal("webhook.test"), data: z.null() }),
]);
export type DeliveryReason = z.infer<typeof deliveryReason>;
const diagnostics = {
  reason: deliveryReason.nullable(),
  messageId: z.string().nullable(),
};
export const recipient = z.object({
  id: resourceId,
  ...diagnostics,
  updatedAt: z.iso.datetime(),
  address,
  status: recipientStatus,
  attempts: z.int().nonnegative(),
});
export const email = z.object({
  classification: z.enum(["transactional", "marketing"]).optional(),
  topicId: z.uuid().nullable().optional(),
  id: emailId,
  from: address,
  subject: headers.subject,
  createdAt: z.iso.datetime(),
  status: emailStatus,
  recipients: z.array(recipient).min(1),
});
export const emailFilters = z.strictObject({
  q: z
    .string()
    .trim()
    .min(1)
    .max(254)
    .regex(/^[^\p{Cc}]+$/u)
    .optional(),
  status: emailStatus.optional(),
  start: z.iso.date().optional(),
  end: z.iso.date().optional(),
  sort: z.enum(["asc", "desc"]).optional(),
  page: z
    .union([
      z
        .string()
        .regex(/^[1-9]\d{0,5}$/)
        .transform(Number),
      z.int().min(1).max(999999),
    ])
    .optional(),
});
export type EmailFilters = z.output<typeof emailFilters>;
export const emailPage = z.object({
  data: z.array(
    email.omit({ recipients: true }).extend({ to: address, recipientCount: z.int().positive() }),
  ),
  hasMore: z.boolean(),
});
export type EmailPage = z.infer<typeof emailPage>;
export const deliveryEvent = z.object({
  id: resourceId,
  recipientId: resourceId,
  attempt: z.int().nonnegative(),
  status: recipientStatus,
  source: z.enum(["sendock", "provider"]),
  ...diagnostics,
  occurredAt: z.iso.datetime(),
  recordedAt: z.iso.datetime(),
});
export type DeliveryEvent = z.infer<typeof deliveryEvent>;
export const eventPage = z.object({
  data: z.array(deliveryEvent),
  nextCursor: resourceId.nullable(),
});
export const addSuppression = z.strictObject({ address });
export const suppression = z.object({
  id: resourceId,
  address,
  reason: z.enum(["manual", "complaint", "hard_bounce"]),
  createdAt: z.iso.datetime(),
  removedAt: z.iso.datetime().nullable(),
  recipientId: resourceId.nullable(),
  createdByKeyId: resourceId.nullable(),
  removedByKeyId: resourceId.nullable(),
});
export const suppressionFilters = pageQuery.extend({
  address: address.optional(),
  reason: suppression.shape.reason.optional(),
});
export type SuppressionFilters = z.output<typeof suppressionFilters>;
export type Suppression = z.infer<typeof suppression>;
export const suppressionPage = z.object({
  data: z.array(suppression),
  nextCursor: resourceId.nullable(),
});
export const errorCode = z.enum([
  "invalid_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "idempotency_conflict",
  "domain_conflict",
  "state_conflict",
  "payload_too_large",
  "rate_limited",
  "quota_exceeded",
  "sending_suspended",
  "sandbox_restricted",
  "webhooks_unavailable",
  "internal_error",
]);
export const apiError = z.object({
  error: z.object({ code: errorCode, message: z.string().optional() }),
});

export type SendEmail = z.infer<typeof sendEmail>;
export type Email = z.infer<typeof email>;
export type RecipientStatus = z.infer<typeof recipientStatus>;
export type ErrorCode = z.infer<typeof errorCode>;
