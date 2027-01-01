import { permission, usageSummary, usage } from "@sendock/contracts";
import { createSendock, digest, SendockError } from "@sendock/core";
import { postgresDatabase } from "@sendock/database";
import { it, expect, beforeAll, afterAll, describe } from "vitest";
import { compose, type start, token } from "./compose.js";

export function usageTests(stack: () => Awaited<ReturnType<typeof start>>) {
  describe("usage and sending controls", () => {
    const msg = { from: "a@policy.test", subject: "Local", text: "Test", to: "ok@example.test" };
    const org = crypto.randomUUID();
    const ctx = { token: crypto.randomUUID() };
    const db = () => postgresDatabase(stack().pool);
    const service = () => createSendock({ database: db() });
    function request(path: string, embedded = false, secret: string = ctx.token) {
      return fetch((embedded ? stack().embedded : stack().api).replace(/\/emails$/, "") + path, {
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        ...(path === "/emails" ? { method: "POST", body: JSON.stringify(msg) } : {}),
      });
    }
    beforeAll(async () => {
      compose("stop", "worker");
      const { pool } = stack();
      await pool.query("INSERT INTO sendock.organizations VALUES ($1,'Limits')", [org]);
      await pool.query("INSERT INTO sendock.domains VALUES ('policy.test',$1,now())", [org]);
      await pool.query(
        "INSERT INTO sendock.api_keys(organization_id,digest,permissions) VALUES ($1,$2,$3)",
        [org, digest(ctx.token), permission.options],
      );
    }, 30000);
    afterAll(() => compose("start", "worker"), 30000);
    it("serializes optional host hooks, skips replays and rechecks eligibility before claim", async () => {
      const { pool } = stack();
      const id = crypto.randomUUID();
      await pool.query("INSERT INTO sendock.organizations(id,name) VALUES ($1,'Hosted')", [id]);
      const sizes: number[] = [];
      const hosted = postgresDatabase(
        pool,
        {},
        {
          async domain(query, organizationId) {
            const [row] =
              await query`SELECT 1 FROM sendock.domains WHERE organization_id=${organizationId}`;
            if (row) throw new SendockError("forbidden");
          },
          async intake(query, organizationId, n) {
            sizes.push(n);
            const [row] =
              await query`SELECT 1 FROM sendock.emails WHERE organization_id=${organizationId}`;
            if (row) throw new SendockError("quota_exceeded");
          },
          async claim(query, organizationId) {
            const [row] =
              await query`SELECT id FROM sendock.organizations WHERE id=${organizationId}`;
            expect(row?.id).toBe(id);
            return false;
          },
        },
      );
      const domains = await Promise.allSettled(
        ["one.test", "two.test"].map((name) =>
          hosted.domains.register(id, name, "challenge", null),
        ),
      );
      expect(domains.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const { rows } = await pool.query(
        "UPDATE sendock.domains SET verified_at=now() WHERE organization_id=$1 RETURNING name",
        [id],
      );
      const blocked = "blocked@example.test";
      await hosted.history.add(id, blocked);
      const input = { ...msg, from: `a@${rows[0].name}`, to: [msg.to, blocked] };
      const key = { key: "original", hash: "original" };
      const [first, replay] = await Promise.all([
        hosted.accept(id, input, key),
        hosted.accept(id, input, key),
      ]);
      expect(first.id).toBe(replay.id);
      expect(sizes).toEqual([1]);
      await expect(
        hosted.accept(id, input, { key: "another", hash: "another" }),
      ).rejects.toMatchObject({ code: "quota_exceeded" });
      const [recipient] = (await hosted.get(id, first.id))?.recipients ?? [];
      if (!recipient) throw new Error("Missing recipient");
      expect(await hosted.claim(recipient.id)).toBeNull();
      expect((await hosted.get(id, first.id))?.recipients[0]?.reason).toBe("policy_ineligible");
      expect(
        (await pool.query("SELECT 1 FROM sendock.idempotency WHERE organization_id=$1", [id]))
          .rowCount,
      ).toBe(1);
    });
    it("serializes reservations across hosts, settles once and invalidates queued work on suspension", async () => {
      const { configurePolicy, emails, suppressions, usage: meter } = service();
      expect((await request("/usage", false, token)).status).toBe(403);
      await configurePolicy(org, { daily: 3 }, "operator");
      const address = "blocked@example.test";
      await suppressions.add({ address }, ctx);
      const replay = { ...ctx, key: "one" };
      const mixed = { ...msg, to: [address, msg.to] };
      const [first, second] = await Promise.all([
        emails.send(mixed, replay),
        emails.send(mixed, replay),
      ]);
      expect(first).toEqual(second);
      const results = await Promise.all(
        Array.from({ length: 9 }, (_, i) => request("/emails", !!(i % 2))),
      );
      expect(results.filter((r) => r.status === 202)).toHaveLength(2);
      for (const res of results.filter((r) => r.status !== 202)) {
        expect(res.status).toBe(429);
        expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
        expect(await res.json()).toMatchObject({ error: { code: "quota_exceeded" } });
      }
      expect(
        usageSummary.parse(await (await request("/usage/summary")).json()).today,
      ).toMatchObject({ accepted: 4, reserved: 3, suppressed: 1, billable: 0 });
      await configurePolicy(org, { monthly: 3 }, "operator");
      await expect(emails.send(msg, ctx)).rejects.toMatchObject({ code: "quota_exceeded" });
      await configurePolicy(org, "suspend", "operator");
      expect(await emails.send(mixed, replay)).toEqual(first);
      await expect(emails.send(msg, ctx)).rejects.toMatchObject({ code: "sending_suspended" });
      await configurePolicy(org, "restore", "operator");
      const recipient = (await emails.get(first.id, ctx)).recipients[1];
      if (!recipient) throw new Error("missing recipient");
      expect(await db().claim(recipient.id)).toBeNull();
      expect((await emails.get(first.id, ctx)).recipients[1]?.reason).toBe("policy_ineligible");
      await configurePolicy(org, { mode: "sandbox", allow: [msg.to] }, "operator");
      await expect(emails.send(mixed, ctx)).rejects.toMatchObject({ code: "sandbox_restricted" });
      const { id } = await emails.send(msg, ctx);
      const [row] = (await emails.get(id, ctx)).recipients;
      if (!row) throw new Error("missing recipient");
      const attempt = await db().claim(row.id);
      if (!attempt) throw new Error("missing claim");
      await db().finish(attempt, { status: "deferred" }, 0);
      const retry = await db().claim(row.id);
      if (!retry?.correlationId) throw new Error("missing retry");
      await db().finish(retry, { status: "unknown" }, 0);
      expect((await meter.summary(ctx)).today).toMatchObject({
        accepted: 5,
        reserved: 2,
        unknown: 1,
        billable: 0,
        failed: 1,
      });
      // An ambiguous handoff is not billable yet, but cannot release capacity.
      await configurePolicy(org, { daily: 3 }, "operator");
      await expect(emails.send(msg, ctx)).rejects.toMatchObject({ code: "quota_exceeded" });
      expect(await emails.send(mixed, replay)).toEqual(first);
      const feedback = {
        address: msg.to,
        messageId: crypto.randomUUID(),
        eventId: crypto.randomUUID(),
        correlationId: retry.correlationId,
        occurredAt: new Date(),
        status: "delivered" as const,
      };
      await Promise.all([service().ingest(feedback), service().ingest(feedback)]);
      await service().ingest({ ...feedback, eventId: "later", status: "submitted" });
      expect(
        usage.parse(await (await request("/usage?days=1", true)).json()).data[0],
      ).toMatchObject({ unknown: 0, billable: 1, submitted: 1, delivered: 1, reserved: 2 });
    });
    it("credits provider suppression without undoing submission evidence or counting it twice", async () => {
      const { configurePolicy, emails, ingest, usage } = service();
      await configurePolicy(org, {}, "ops");
      const before = (await usage.summary(ctx)).today;
      const { id } = await emails.send(msg, ctx);
      const [recipient] = (await emails.get(id, ctx)).recipients;
      if (!recipient) throw new Error("missing recipient");
      const attempt = await db().claim(recipient.id);
      if (!attempt?.correlationId) throw new Error("missing handoff");
      await db().finish(attempt, { status: "submitted" }, 0);
      const event = {
        address: msg.to,
        correlationId: attempt.correlationId,
        eventId: crypto.randomUUID(),
        messageId: crypto.randomUUID(),
        occurredAt: new Date(),
        status: "suppressed" as const,
        reason: "provider_suppressed" as const,
      };
      await ingest(event);
      await ingest({ ...event, eventId: crypto.randomUUID() });
      expect((await usage.summary(ctx)).today).toMatchObject({
        submitted: before.submitted + 1,
        suppressed: before.suppressed + 1,
        billable: before.billable,
        reserved: before.reserved,
      });
    });
    it("evaluates hard bounces over a minimum sample and records automatic suspension", async () => {
      const { configurePolicy, emails, ingest, usage } = service();
      await configurePolicy(
        org,
        {
          reputation: {
            minimum: (await usage.summary(ctx)).today.submitted + 100,
            days: 7,
            hardBounceRate: 0.01,
          },
        },
        "ops",
      );
      const database = db();
      for (let i = 0; i < 2; i++) {
        const { id } = await emails.send(
          { ...msg, to: Array.from({ length: 50 }, (_, j) => `user${i}-${j}@example.test`) },
          ctx,
        );
        const rows = (await emails.get(id, ctx)).recipients;
        for (const [j, row] of rows.entries()) {
          const attempt = await database.claim(row.id);
          if (!attempt?.correlationId) throw new Error("missing attempt");
          await database.finish(attempt, { status: "submitted" }, 0);
          if (j === 0)
            await ingest({
              address: row.address,
              messageId: crypto.randomUUID(),
              eventId: crypto.randomUUID(),
              correlationId: attempt.correlationId,
              occurredAt: new Date(),
              status: "bounced",
              reason: "hard_bounce",
            });
        }
        expect((await usage.summary(ctx)).suspended).toBe(i === 1);
      }
      expect(
        (
          await stack().pool.query(
            "SELECT action FROM sendock.policy_audit WHERE organization_id=$1 ORDER BY id DESC LIMIT 1",
            [org],
          )
        ).rows[0].action,
      ).toBe("auto_suspend");
      await configurePolicy(org, "restore", "ops");
    }, 30000);
    it("applies a host ceiling at intake and immediately before handoff", async () => {
      const { pool } = stack();
      const database = postgresDatabase(pool, { sendingRule: ({ to }) => to !== msg.to });
      await expect(createSendock({ database }).emails.send(msg, ctx)).rejects.toMatchObject({
        code: "forbidden",
      });
      const { emails } = service();
      const { id } = await emails.send(msg, ctx);
      const [row] = (await emails.get(id, ctx)).recipients;
      if (!row) throw new Error("missing recipient");
      expect(await database.claim(row.id)).toBeNull();
      expect((await emails.get(id, ctx)).recipients[0]?.reason).toBe("policy_ineligible");
    });
    it("keeps rejected requests from spending another credential's burst allowance", async () => {
      const second = crypto.randomUUID();
      await stack().pool.query(
        "INSERT INTO sendock.api_keys(organization_id,digest,permissions) VALUES($1,$2,$3)",
        [org, digest(second), ["usage:read"]],
      );
      const perKey = { requestsPerMinute: 1, burst: 1 };
      await service().configurePolicy(org, { requests: { ...perKey, burst: 2 }, perKey }, "ops");
      expect((await request("/usage")).status).toBe(200);
      expect((await request("/usage", true)).status).toBe(429);
      expect((await request("/usage", true, second)).status).toBe(200);
      expect((await request("/usage")).status).toBe(429);
      await service().configurePolicy(org, {}, "ops");
      await stack().pool.query("DELETE FROM sendock.request_buckets WHERE organization_id=$1", [
        org,
      ]);
    });
    it("shares per-key burst state across mounts independently of accounting", async () => {
      await service().configurePolicy(org, { perKey: { requestsPerMinute: 1, burst: 2 } }, "ops");
      const results = await Promise.all(
        [false, true, true, false].map((flag) => request("/usage/summary", flag)),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 200, 429, 429]);
      expect(
        Number(results.find((r) => r.status === 429)?.headers.get("retry-after")),
      ).toBeGreaterThan(0);
    });
  });
}
