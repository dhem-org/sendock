import { z } from "zod";
export * from "./management.js";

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
export const sendEmail = z.union([
  z.strictObject({ ...headers, text: body, html: body.optional() }),
  z.strictObject({ ...headers, html: body }),
]);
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
] as const;
export const recipientStatus = z.enum(recipientStates);
export const emailStatus = z.enum([...recipientStatus.options, "processing", "partial"]);
export const recipient = z.object({
  address,
  status: recipientStatus,
  attempts: z.int().nonnegative(),
});
export const email = z.object({
  id: emailId,
  from: address,
  subject: headers.subject,
  createdAt: z.iso.datetime(),
  status: emailStatus,
  recipients: z.array(recipient).min(1),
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
  "internal_error",
]);
export const apiError = z.object({
  error: z.object({ code: errorCode, message: z.string().optional() }),
});

export type SendEmail = z.infer<typeof sendEmail>;
export type Email = z.infer<typeof email>;
export type RecipientStatus = z.infer<typeof recipientStatus>;
export type ErrorCode = z.infer<typeof errorCode>;
