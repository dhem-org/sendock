import { createHmac, timingSafeEqual } from "node:crypto";
import type { WebhookPayload } from "./api.js";
import { SendockError } from "./transport.js";
export * from "./api.js";
export { SendockError, type SendockOptions, type RequestOptions } from "./transport.js";

/** Authenticate exact request bytes before parsing. Deduplicate the returned event by id. */
export function verifyWebhook(
  rawBody: Uint8Array | string,
  headers: Headers | Record<string, string | string[] | undefined>,
  secret: string,
): WebhookPayload {
  const get = (name: string) => {
    if (headers instanceof Headers) return headers.get(name) ?? "";
    const value = Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
    return typeof value === "string" ? value : "";
  };
  const id = get("webhook-id");
  const timestamp = get("webhook-timestamp");
  const invalid = new SendockError("invalid_webhook");
  if (
    !id ||
    !/^\d{1,16}$/.test(timestamp) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300 ||
    !/^whsec_[A-Za-z0-9+/]{43}=$/.test(secret)
  )
    throw invalid;
  const key = Buffer.from(secret.slice(6), "base64");
  if (key.toString("base64") !== secret.slice(6)) throw invalid;
  const expected = createHmac("sha256", key)
    .update(`${id}.${timestamp}.`)
    .update(rawBody)
    .digest("base64");
  const signed = Buffer.from(`v1,${expected}`);
  const valid = get("webhook-signature")
    .split(" ")
    .some((entry) => {
      const bytes = Buffer.from(entry);
      return bytes.length === signed.length && timingSafeEqual(bytes, signed);
    });
  if (!valid) throw invalid;
  try {
    const event: WebhookPayload = JSON.parse(Buffer.from(rawBody).toString("utf8"));
    if (event.id === id && event.version === 1) return event;
  } catch {
    /* Never include the payload in errors. */
  }
  throw invalid;
}
