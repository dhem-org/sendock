import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import express from "express";
import type { Pool } from "pg";

export function verifyWebhook(secret: string, headers: IncomingHttpHeaders, raw: Buffer) {
  const id = headers["webhook-id"],
    timestamp = headers["webhook-timestamp"],
    signatures = headers["webhook-signature"];
  if (
    typeof id !== "string" ||
    typeof timestamp !== "string" ||
    typeof signatures !== "string" ||
    !/^\d+$/.test(timestamp) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
  )
    return null;
  if (!/^whsec_[A-Za-z0-9+/]{43}=$/.test(secret)) return null;
  const expected = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(`${id}.${timestamp}.`)
    .update(raw)
    .digest();
  const valid = signatures.split(" ").some((entry) => {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(entry)) return false;
    const actual = Buffer.from(entry.slice(3), "base64");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
  if (!valid) return null;
  const event = JSON.parse(raw.toString("utf8"));
  return event.id === id && event.version === 1 ? event : null;
}

// Mount before express.json(). This table belongs to the receiving application,
// NOT Sendock: CREATE TABLE inbox(id uuid PRIMARY KEY, event jsonb NOT NULL);
export function receiver(pool: Pick<Pool, "query">, secret: string): express.Router {
  const router = express.Router();
  router.post(
    "/events",
    express.raw({ type: "application/json", limit: "64kb", inflate: false }),
    async (req, res) => {
      const event = Buffer.isBuffer(req.body) && verifyWebhook(secret, req.headers, req.body);
      if (!event) {
        res.sendStatus(400);
        return;
      }
      await pool.query("INSERT INTO inbox(id,event) VALUES($1,$2) ON CONFLICT(id) DO NOTHING", [
        event.id,
        event,
      ]);
      res.sendStatus(204); // duplicates are successful too; consume the durable inbox separately
    },
  );
  return router;
}
