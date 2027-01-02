import { z } from "zod";

const count = z.int().nonnegative();
const ratio = z.number().min(0).max(1);
const rate = z.strictObject({
  requestsPerMinute: z.int().min(1).max(1_000_000),
  burst: z.int().min(1).max(100_000),
});
const reputationRule = z.strictObject({
  days: z.int().min(1).max(90).default(30),
  minimum: z.int().min(100).default(1000),
  hardBounceRate: ratio.gt(0).optional(),
  complaintRate: ratio.gt(0).optional(),
});
export const sendingPolicy = z.strictObject({
  webhookLimit: count.optional(),
  daily: count.optional(),
  monthly: count.optional(),
  mode: z.enum(["production", "sandbox"]).default("production"),
  allow: z.array(z.email().toLowerCase()).max(1000).default([]),
  requests: rate.optional(),
  perKey: rate.optional(),
  reputation: reputationRule.optional(),
  marketing: z
    .strictObject({
      enabled: z.boolean(),
      monthly: count.optional(),
      reservation: count.optional(),
      reputation: reputationRule.optional(),
    })
    .optional(),
});
export type SendingPolicy = z.output<typeof sendingPolicy>;
export type PolicyInput = z.input<typeof sendingPolicy>;
export const usageQuery = z.strictObject({
  days: z.coerce.number().int().min(1).max(90).default(30),
});
export const totals = z.object({
  accepted: count,
  submitted: count,
  suppressed: count,
  delivered: count,
  bounced: count,
  hardBounced: count,
  complained: count,
  failed: count,
  reserved: count,
  unknown: count,
  billable: count,
});
export type Totals = z.infer<typeof totals>;
export const usage = z.object({ data: z.array(totals.extend({ date: z.iso.date() })) });
export const usageSummary = z.object({
  today: totals,
  month: totals,
  dailyLimit: count.nullable(),
  monthlyLimit: count.nullable(),
  suspended: z.boolean(),
  mode: z.enum(["production", "sandbox"]),
  reputation: z.object({
    days: count,
    submitted: count,
    hardBounceRate: ratio.nullable(),
    complaintRate: ratio.nullable(),
  }),
});
export type UsageSummary = z.infer<typeof usageSummary>;
