import { z } from "zod";
import { resourceId } from "./management.js";

export const webhookEvent = z.enum([
  "email.accepted",
  "email.submitting",
  "email.deferred",
  "email.submitted",
  "email.failed",
  "email.unknown",
  "email.delivered",
  "email.bounced",
  "email.complained",
  "email.rejected",
  "email.suppressed",
]);
export const webhookType = z.enum([...webhookEvent.options, "webhook.test"]);
const subscriptions = z
  .array(webhookEvent)
  .min(1)
  .max(webhookEvent.options.length)
  .refine((v) => new Set(v).size === v.length)
  .meta({ uniqueItems: true });
export const createWebhook = z.strictObject({
  url: z
    .url()
    .max(2048)
    .refine((s) => s.isWellFormed() && !s.includes("\0")),
  events: subscriptions,
});
export const updateWebhook = createWebhook
  .partial()
  .extend({ enabled: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0)
  .meta({ minProperties: 1 });
export const webhook = createWebhook.extend({
  id: resourceId,
  createdAt: z.iso.datetime(),
  enabled: z.boolean(),
});
export const issuedWebhook = webhook.extend({
  secret: z.string().describe("Standard Webhooks secret. Save now; never returned again."),
});
const date = z.iso.datetime().nullable();
const count = z.int().nonnegative();
export const webhookDelivery = z.object({
  id: resourceId,
  endpointId: resourceId,
  eventId: resourceId,
  type: webhookType,
  status: z.enum(["pending", "sending", "succeeded", "failed", "cancelled"]),
  attempts: count,
  replays: count,
  createdAt: z.iso.datetime(),
  nextAttemptAt: date,
});
export const webhookAttempt = z.object({
  id: resourceId,
  attempt: count,
  startedAt: z.iso.datetime(),
  finishedAt: date,
  httpStatus: z.int().nullable(),
  error: z
    .enum([
      "http",
      "network",
      "unsafe_destination",
      "timeout",
      "response_too_large",
      "worker_expired",
      "signing",
    ])
    .nullable(),
});
const page = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), nextCursor: resourceId.nullable() });
export const webhookPage = page(webhook);
export const webhookDeliveryPage = page(webhookDelivery);
export const webhookAttemptPage = page(webhookAttempt);
export type CreateWebhook = z.infer<typeof createWebhook>;
export type UpdateWebhook = z.infer<typeof updateWebhook>;
export type Webhook = z.infer<typeof webhook>;
export type WebhookDelivery = z.infer<typeof webhookDelivery>;
export type WebhookAttempt = z.infer<typeof webhookAttempt>;
