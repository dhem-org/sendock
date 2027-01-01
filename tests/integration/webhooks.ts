import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";
import { embeddedApp } from "../../examples/embedded/src/app.js";
import {
  permission,
  issuedWebhook,
  webhookDelivery,
  webhookPayload,
  webhookDeliveryPage,
} from "@sendock/contracts";
import { createSendock, digest } from "@sendock/core";
import { postgresDatabase } from "@sendock/database";
import { webhookQueue } from "@sendock/queue";
import { createWebhookWorker } from "@sendock/worker";
import { expect, it, describe, beforeAll, afterAll } from "vitest";
import { receiver as inbox, verifyWebhook } from "../../examples/embedded/src/receiver.js";
import { compose, type start, token } from "./compose.js";

export function webhookTests(stack: () => Awaited<ReturnType<typeof start>>) {
  describe("customer webhooks", () => {
    const org = randomUUID(),
      ctx = { token: randomUUID() },
      other = { token: randomUUID() };
    const encryptionKey = randomBytes(32).toString("base64");
    const requests: { headers: IncomingHttpHeaders; raw: Buffer }[] = [];
    let code = 503;
    const receiver = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      requests.push({ headers: req.headers, raw: Buffer.concat(chunks) });
      res.writeHead(code).end();
    });
    let localOrigin: string;
    let queue: ReturnType<typeof webhookQueue>;
    const db = () => postgresDatabase(stack().pool);
    const app = () =>
      createSendock({
        database: db(),
        webhooks: { encryptionKey, localOrigin, queue, maxAttempts: 2 },
      });
    const due = (id: string) =>
      stack().pool.query(
        "UPDATE sendock.webhook_deliveries SET run_at=now(),relay_at=now() WHERE id=$1",
        [id],
      );
    function read(path: string, secret: string = ctx.token, embedded = false) {
      return fetch((embedded ? stack().embedded : stack().api).replace(/\/emails$/, "") + path, {
        headers: { authorization: `Bearer ${secret}` },
      });
    }
    beforeAll(async () => {
      compose("stop", "worker");
      const { pool } = stack();
      for (const [id, secret] of [
        [org, ctx.token],
        [randomUUID(), other.token],
      ] as const) {
        await pool.query("INSERT INTO sendock.organizations VALUES($1,'Webhooks')", [id]);
        await pool.query(
          "INSERT INTO sendock.api_keys(organization_id,digest,permissions) VALUES ($1,$2,$3)",
          [id, digest(secret), permission.options],
        );
      }
      await pool.query("INSERT INTO sendock.domains VALUES ('hooks.test',$1,now())", [org]);
      receiver.listen(0, "127.0.0.1");
      await once(receiver, "listening");
      const target = receiver.address();
      if (!target || typeof target === "string") throw new Error("Missing fixture");
      localOrigin = `http://127.0.0.1:${target.port}`;
      queue = webhookQueue(`redis://${compose("port", "redis", "6379")}`);
    }, 30000);
    afterAll(async () => {
      receiver.close();
      await queue?.close();
      compose("start", "worker");
    }, 30000);
    it("registers, tests and disables an endpoint through a loopback-only embedded mount", async () => {
      const server = embeddedApp(app()).listen(0, "127.0.0.1");
      try {
        await once(server, "listening");
        const target = server.address();
        if (!target || typeof target === "string") throw new Error("Missing mount");
        const call = (path: string, method: string, body?: object) =>
          fetch(`http://127.0.0.1:${target.port}/api/sendock/v1/webhooks${path}`, {
            method,
            headers: { authorization: `Bearer ${ctx.token}`, "content-type": "application/json" },
            ...(body ? { body: JSON.stringify(body) } : {}),
          });
        const created = await call("", "POST", {
          url: `${localOrigin}/events`,
          events: ["email.bounced"],
        });
        expect(created.status).toBe(201);
        const { id } = issuedWebhook.parse(await created.json());
        const test = await call(`/${id}/test`, "POST");
        expect(test.status).toBe(202);
        const job = webhookDelivery.parse(await test.json());
        expect((await call(`/${id}`, "PATCH", { enabled: false })).status).toBe(200);
        expect((await call(`/${id}/test`, "POST")).status).toBe(409);
        expect((await call(`/${id}`, "DELETE")).status).toBe(204);
        await app().webhookDispatch?.process(job.id);
        expect((await app().webhooks.delivery(job.id, ctx)).status).toBe("cancelled");
      } finally {
        server.close();
      }
    });
    it("atomically fans out subscribed history, fences concurrent claims, rotates, exhausts retries and replays once", async () => {
      const { webhooks, webhookDispatch: worker, emails, ingest } = app();
      if (!worker) throw new Error("Missing worker");
      await expect(
        webhooks.create({ url: "https://127.0.0.1", events: ["email.delivered"] }, ctx),
      ).rejects.toMatchObject({ code: "invalid_request" });
      const endpoint = await webhooks.create(
        { url: `${localOrigin}/callback`, events: ["email.accepted", "email.delivered"] },
        ctx,
      );
      const { id } = endpoint;
      expect((await read("/webhooks", token)).status).toBe(403);
      expect((await read(`/webhooks/${id}`, other.token, true)).status).toBe(404);
      expect(await (await read(`/webhooks/${id}`)).json()).not.toHaveProperty("secret");
      const mail = {
        from: "a@hooks.test",
        to: "safe@example.test",
        subject: "private",
        text: "private body",
      };
      const replay = { ...ctx, key: "webhook" };
      const { pool } = stack();
      await pool.query(
        "ALTER TABLE sendock.outbox ADD CONSTRAINT rollback_hook CHECK(false) NOT VALID",
      );
      try {
        await expect(emails.send(mail, replay)).rejects.toThrow();
      } finally {
        await pool.query("ALTER TABLE sendock.outbox DROP CONSTRAINT rollback_hook");
      }
      expect((await webhooks.deliveries(id, {}, ctx)).data).toHaveLength(0);
      expect((await app().usage.summary(ctx)).today.accepted).toBe(0);
      const accepted = await emails.send(mail, replay);
      expect(await emails.send(mail, replay)).toEqual(accepted);
      const [recipient] = (await emails.get(accepted.id, ctx)).recipients;
      if (!recipient) throw new Error("missing recipient");
      const attempt = await db().claim(recipient.id);
      if (!attempt?.correlationId) throw new Error("missing handoff");
      const evidence = {
        address: mail.to,
        correlationId: attempt.correlationId,
        messageId: randomUUID(),
        eventId: randomUUID(),
        status: "delivered" as const,
        occurredAt: new Date(),
      };
      await ingest(evidence);
      await ingest(evidence);
      await db().finish(attempt, { status: "submitted", messageId: evidence.messageId }, 0);
      const list = webhookDeliveryPage.parse(
        await (await read(`/webhooks/${id}/deliveries`, ctx.token, true)).json(),
      );
      expect(list.data).toHaveLength(2);
      const job = list.data.find((r) => r.type === "email.delivered");
      if (!job) throw new Error("missing webhook");
      const history = await emails.events(accepted.id, {}, ctx);
      expect(job.eventId).toBe(history.data.find((e) => e.status === "delivered")?.id);
      expect((await read(`/webhook-deliveries/${job.id}`, other.token)).status).toBe(404);
      await expect(webhooks.payload(job.id, other)).rejects.toMatchObject({ code: "not_found" });
      await expect(webhooks.attempts(job.id, {}, other)).rejects.toMatchObject({
        code: "not_found",
      });
      await expect(webhooks.rotate(id, other)).rejects.toMatchObject({ code: "not_found" });
      await expect(webhooks.delete(id, other)).rejects.toMatchObject({ code: "not_found" });
      await expect(webhooks.replay(job.id, other)).rejects.toMatchObject({ code: "not_found" });
      const rotated = await webhooks.rotate(id, ctx);
      const stored = (
        await pool.query("SELECT secret,previous_secret FROM sendock.webhooks WHERE id=$1", [id])
      ).rows[0];
      expect([stored.secret, stored.previous_secret].every((s) => !s.startsWith("whsec_"))).toBe(
        true,
      );
      code = 503;
      const before = requests.length;
      await Promise.all([worker.process(job.id), worker.process(job.id)]);
      expect(requests).toHaveLength(before + 1);
      const first = requests[before];
      if (!first) throw new Error("missing request");
      for (const { secret } of [endpoint, rotated]) {
        const payload = webhookPayload.parse(verifyWebhook(secret, first.headers, first.raw));
        expect(payload).toMatchObject({
          id: job.eventId,
          type: "email.delivered",
          data: { emailId: accepted.id, recipientId: recipient.id },
        });
      }
      expect(first.raw.toString()).not.toMatch(/private|safe@example/);
      expect(await webhooks.delivery(job.id, ctx)).toMatchObject({
        status: "pending",
        attempts: 1,
      });
      await worker.process(job.id);
      expect(requests).toHaveLength(before + 1);
      await due(job.id);
      await worker.process(job.id);
      expect(await webhooks.delivery(job.id, ctx)).toMatchObject({ status: "failed", attempts: 2 });
      expect((await emails.get(accepted.id, ctx)).status).toBe("delivered");
      const replays = await Promise.allSettled([
        webhooks.replay(job.id, ctx),
        webhooks.replay(job.id, ctx),
      ]);
      expect(replays.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      await pool.query(
        "UPDATE sendock.webhooks SET previous_until=now()-interval '1 second' WHERE id=$1",
        [id],
      );
      code = 204;
      await worker.process(job.id);
      expect(await webhooks.delivery(job.id, ctx)).toMatchObject({
        status: "succeeded",
        replays: 1,
        attempts: 3,
      });
      expect(
        (await webhooks.attempts(job.id, {}, ctx)).data.map((r) => r.httpStatus).sort(),
      ).toEqual([204, 503, 503]);
      const last = requests.at(-1);
      if (!last) throw new Error("missing replay");
      expect(last.raw.equals(first.raw)).toBe(true);
      expect(verifyWebhook(endpoint.secret, last.headers, last.raw)).toBeNull();
      expect(verifyWebhook(rotated.secret, last.headers, last.raw)).toMatchObject({
        id: job.eventId,
      });
      await expect(webhooks.replay(job.id, ctx)).rejects.toMatchObject({ code: "state_conflict" });
      await webhooks.update(id, { enabled: false }, ctx);
      await expect(webhooks.test(id, ctx)).rejects.toMatchObject({ code: "state_conflict" });
      await webhooks.update(id, { enabled: true, events: ["email.failed"] }, ctx);
      const pending = list.data.find((row) => row.type === "email.accepted");
      if (!pending) throw new Error("missing acceptance");
      await worker.process(pending.id);
      expect((await webhooks.delivery(pending.id, ctx)).status).toBe("cancelled");
      await webhooks.delete(id, ctx);
      expect((await read(`/webhooks/${id}`)).status).toBe(404);
    });
    it("acknowledges redelivery only after a single durable receiver insert", async () => {
      const connection = await stack().pool.connect();
      const host = embeddedApp(app());
      const server = host.listen(0, "127.0.0.1");
      try {
        await once(server, "listening");
        const target = server.address();
        if (!target || typeof target === "string") throw new Error("Missing local listener");
        const origin = `http://127.0.0.1:${target.port}`;
        const service = createSendock({
          database: db(),
          webhooks: { encryptionKey, queue, localOrigin: origin },
        });
        const hook = await service.webhooks.create(
          { url: `${origin}/events`, events: ["email.failed"] },
          ctx,
        );
        await connection.query("CREATE TEMP TABLE inbox(id uuid PRIMARY KEY,event jsonb NOT NULL)");
        host.use(inbox(connection, hook.secret));
        const job = await service.webhooks.test(hook.id, ctx);
        await service.webhookDispatch?.process(job.id);
        expect((await service.webhooks.delivery(job.id, ctx)).status).toBe("succeeded");
        // Simulate a lost success acknowledgement in the producer.
        await stack().pool.query(
          "UPDATE sendock.webhook_deliveries SET status='failed',terminal_at=now() WHERE id=$1",
          [job.id],
        );
        await service.webhooks.replay(job.id, ctx);
        await service.webhookDispatch?.process(job.id);
        expect((await service.webhooks.delivery(job.id, ctx)).status).toBe("succeeded");
        expect((await connection.query("SELECT id FROM inbox")).rows).toEqual([
          { id: job.eventId },
        ]);
        await service.webhooks.delete(hook.id, ctx);
      } finally {
        server.close();
        connection.release(true);
      }
    });
    it("bounds concurrent subscriptions, including reactivation", async () => {
      const { configurePolicy, webhooks } = app();
      await configurePolicy(org, { webhookLimit: 1 }, "operator");
      const create = () => webhooks.create({ url: localOrigin, events: ["email.accepted"] }, ctx);
      const results = await Promise.allSettled([create(), create()]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const [first] = (await webhooks.list({}, ctx)).data;
      if (!first) throw new Error("missing endpoint");
      await webhooks.update(first.id, { enabled: false }, ctx);
      const second = await create();
      await expect(webhooks.update(first.id, { enabled: true }, ctx)).rejects.toMatchObject({
        code: "state_conflict",
      });
      await webhooks.delete(first.id, ctx);
      await webhooks.delete(second.id, ctx);
    });
    it("recovers a lost BullMQ job and a crashed attempt, ignoring stale completion", async () => {
      code = 204;
      const service = app();
      const { webhooks } = service;
      const endpoint = await webhooks.create(
        { url: `${localOrigin}/test`, events: ["email.submitted"] },
        ctx,
      );
      const job = await webhooks.test(endpoint.id, ctx);
      const store = db().webhooks;
      if (!store) throw new Error("Missing store");
      const ids = await store.reserveBatch();
      expect(ids).toContain(job.id);
      await queue.publish(ids);
      compose("exec", "-T", "redis", "redis-cli", "flushdb");
      await due(job.id);
      expect(await store.reserveBatch()).toContain(job.id);
      const hold = await store.claim(job.id, 2);
      if (!hold) throw new Error("missing claim");
      expect(await store.claim(job.id, 2)).toBeNull();
      await due(job.id);
      const worker = createWebhookWorker(service, { pollMs: 30, concurrency: 2 });
      try {
        await expect
          .poll(async () => (await webhooks.delivery(job.id, ctx)).status, { timeout: 5000 })
          .toBe("succeeded");
      } finally {
        await worker.close();
      }
      await store.finish(job.id, hold.attempt, { error: "network", httpStatus: null }, null);
      expect(await webhooks.delivery(job.id, ctx)).toMatchObject({
        attempts: 2,
        status: "succeeded",
      });
      expect(
        (await webhooks.attempts(job.id, {}, ctx)).data.some((a) => a.error === "worker_expired"),
      ).toBe(true);
      const last = requests.at(-1);
      if (!last) throw new Error("missing test event");
      expect(
        webhookPayload.parse(verifyWebhook(endpoint.secret, last.headers, last.raw)),
      ).toMatchObject({ type: "webhook.test", id: job.eventId });
      await webhooks.delete(endpoint.id, ctx);
    }, 15000);
  });
}
