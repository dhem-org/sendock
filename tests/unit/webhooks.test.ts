import { randomBytes, randomUUID, createHmac } from "node:crypto";
import { expect, it, vi } from "vitest";
import { webhookSigner } from "../../packages/core/src/webhook-signing.js";
import { verifyWebhook } from "../../examples/embedded/src/receiver.js";
import { sendingPolicy } from "@sendock/contracts";

it("authenticates tenant-bound ciphertext and verifies raw Standard Webhooks bytes across rotation", () => {
  const signer = webhookSigner(randomBytes(32).toString("base64"));
  const org = randomUUID(),
    endpoint = randomUUID(),
    id = randomUUID();
  const old = signer.issue(org, endpoint),
    fresh = signer.issue(org, endpoint);
  const event = { id, version: 1, value: "café" };
  const payload = JSON.stringify(event, null, 2),
    raw = Buffer.from(payload);
  const headers = signer.headers(org, endpoint, [fresh.sealed, old.sealed], id, payload);
  const timestamp = headers["webhook-timestamp"];
  expect(headers["webhook-signature"].split(" ")).toHaveLength(2);
  for (const { secret } of [old, fresh]) {
    const mac = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
      .update(`${id}.${timestamp}.${payload}`)
      .digest("base64");
    expect(headers["webhook-signature"].includes(`v1,${mac}`)).toBe(true);
    expect(verifyWebhook(secret, headers, raw)).toEqual(event);
    expect(verifyWebhook(secret, headers, Buffer.from(JSON.stringify(event)))).toBeNull();
  }
  expect(
    verifyWebhook(old.secret, signer.headers(org, endpoint, [fresh.sealed], id, payload), raw),
  ).toBeNull();
  expect(() => signer.headers(randomUUID(), endpoint, [old.sealed], id, payload)).toThrow();
  expect(() => signer.headers(org, randomUUID(), [old.sealed], id, payload)).toThrow();
  expect(() => webhookSigner("short")).toThrow();
  vi.useFakeTimers();
  try {
    for (const offset of [-301, 301]) {
      vi.setSystemTime((Number(timestamp) + offset) * 1000);
      expect(verifyWebhook(old.secret, headers, raw)).toBeNull();
    }
  } finally {
    vi.useRealTimers();
  }
});
it("does not enable automatic thresholds by default or accept tiny samples", () => {
  expect(sendingPolicy.parse({})).toEqual({ mode: "production", allow: [] });
  for (const input of [
    { daily: -1 },
    { reputation: { minimum: 5 } },
    { reputation: { complaintRate: 0 } },
    { requests: { requestsPerMinute: 1, burst: 0 } },
    { allow: ["*"] },
    { mode: "live" },
  ])
    expect(sendingPolicy.safeParse(input).success).toBe(false);
});
