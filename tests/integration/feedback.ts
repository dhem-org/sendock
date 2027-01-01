import { SESv2Client, type SendEmailCommand } from "@aws-sdk/client-sesv2";
import { eventPage, suppression, suppressionPage, permission } from "@sendock/contracts";
import { createSendock, digest, type ProviderEvent, type Queue } from "@sendock/core";
import { postgresDatabase } from "@sendock/database";
import { sesProvider } from "@sendock/provider-ses";
import { parseFeedback } from "@sendock/provider-ses/feedback";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { compose, type start, token } from "./compose.js";

const source = {
  region: "us-east-1",
  configurationSet: "receipts",
  topicArn: "arn:aws:sns:us-east-1:123456789012:events",
};
const message = { from: "sender@feedback.test", subject: "Receipt", text: "Test only" };
const queue: Queue = { publish: vi.fn(), consume: vi.fn() };
const ctx = { token: crypto.randomUUID() };
const other = { token: crypto.randomUUID() };

export function feedbackTests(stack: () => Awaited<ReturnType<typeof start>>) {
  describe("delivery feedback", () => {
    const org = crypto.randomUUID(),
      foreign = crypto.randomUUID();
    const db = () => postgresDatabase(stack().pool);
    const api = () => createSendock({ database: db() });
    function request(
      path: string,
      method = "GET",
      body?: object,
      secret: string = ctx.token,
      embedded = false,
    ) {
      const base = (embedded ? stack().embedded : stack().api).replace(/\/emails$/, "");
      return fetch(base + path, {
        method,
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    beforeAll(async () => {
      compose("stop", "worker");
      const { pool } = stack();
      for (const [id, secret, name] of [
        [org, ctx.token, "feedback.test"],
        [foreign, other.token, "unrelated.test"],
      ] as const) {
        await pool.query("INSERT INTO sendock.organizations VALUES ($1,'Feedback')", [id]);
        await pool.query("INSERT INTO sendock.domains VALUES ($1,$2,now())", [name, id]);
        await pool.query(
          "INSERT INTO sendock.api_keys (organization_id,digest,permissions) VALUES ($1,$2,$3)",
          [id, digest(secret), permission.options],
        );
      }
    }, 30000);
    afterAll(() => compose("start", "worker"), 30000);

    it("shares manual blocks, permission checks and audit across hosts and rechecks before handoff", async () => {
      const path = "/suppressions";
      const address = "Blocked@example.test";
      const create = () => request(path, "POST", { address });
      expect((await request(path, "GET", undefined, token)).status).toBe(403);
      expect((await request(path, "POST", { address, organizationId: foreign })).status).toBe(400);
      const responses = await Promise.all([create(), create()]);
      expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
      const first = suppression.parse(await responses.find((r) => r.status === 201)?.json());
      expect(first.createdByKeyId).toBeTruthy();
      expect((await request(`${path}/${first.id}`, "DELETE", undefined, other.token)).status).toBe(
        404,
      );
      const second = "queued@example.test";
      const input = { ...message, to: [address.toLowerCase(), second, "permitted@example.test"] };
      const replay = { ...ctx, key: "suppressed" };
      const { emails, suppressions } = api();
      const accepted = await emails.send(input, replay);
      const rows = (await emails.get(accepted.id, ctx)).recipients;
      expect(rows.map((row) => row.status)).toEqual(["suppressed", "accepted", "accepted"]);
      await suppressions.add({ address: second }, ctx);
      const send = vi.fn(async () => "submitted" as const);
      const { dispatch } = createSendock({ database: db(), queue, provider: { send } });
      await Promise.all(rows.map((row) => dispatch?.process(row.id)));
      expect(send).toHaveBeenCalledOnce();
      const result = await emails.get(accepted.id, ctx);
      expect(result.status).toBe("partial");
      expect(result.recipients.map((r) => [r.status, r.reason, r.attempts])).toEqual([
        ["suppressed", "manual", 0],
        ["suppressed", "manual", 0],
        ["submitted", null, 1],
      ]);
      expect((await suppressions.list({}, other)).data).toEqual([]);
      const isolated = await emails.send(
        { ...message, from: "sender@unrelated.test", to: address },
        other,
      );
      expect((await emails.get(isolated.id, other)).status).toBe("accepted");
      const page = suppressionPage.parse(await (await request(`${path}?limit=1`)).json());
      const next = suppressionPage.parse(
        await (await request(`${path}?after=${page.nextCursor}`)).json(),
      );
      expect(next.data).toHaveLength(1);
      expect(
        (await request(`${path}/${first.id}`, "DELETE", undefined, ctx.token, true)).status,
      ).toBe(204);
      const removed = (await suppressions.list({}, ctx)).data.find((row) => row.id === first.id);
      expect(removed?.removedByKeyId).toBe(first.createdByKeyId);
      expect(removed?.removedAt).toBeTruthy();
      expect(await emails.send(input, replay)).toEqual(accepted);
      expect((await emails.get(accepted.id, ctx)).recipients[0]?.status).toBe("suppressed");
      const fresh = await emails.send({ ...message, to: address }, ctx);
      expect((await emails.get(fresh.id, ctx)).status).toBe("accepted");
    });

    it("binds SES readiness and handles duplicate feedback before SendEmail returns", async () => {
      const client = new SESv2Client({
        region: source.region,
        endpoint: "http://127.0.0.1:1",
        maxAttempts: 1,
        credentials: { accessKeyId: "local", secretAccessKey: "local" },
      });
      const sdk = vi.fn();
      client.send = sdk;
      const provider = sesProvider({ ...source, client });
      const dns = new Map<string, string[]>();
      const increment = vi.fn();
      const service = createSendock({
        database: db(),
        queue,
        provider,
        resolver: async (name) => dns.get(name) ?? [],
        metrics: { increment },
      });
      try {
        const domain = await service.domains.register({ name: "ses.test" }, ctx);
        await expect(service.domains.provision(domain.id, ctx)).rejects.toMatchObject({
          code: "state_conflict",
        });
        expect((await service.domains.verify(domain.id, ctx)).domain.providerReady).toBe(false);
        expect(sdk).not.toHaveBeenCalled();
        dns.set(domain.challenge.name, [domain.challenge.expected]);
        sdk.mockResolvedValue({
          IdentityType: "DOMAIN",
          VerifiedForSendingStatus: true,
          DkimAttributes: {
            Tokens: ["a", "b", "c"],
            Status: "SUCCESS",
            SigningEnabled: true,
            SigningHostedZone: "dkim.amazonses.com",
          },
        });
        const check = await service.domains.verify(domain.id, ctx);
        const manager = await service.apiKeys.create(
          { name: "Readiness", permissions: ["domains:manage"] },
          ctx,
        );
        await expect(service.domains.provision(domain.id, manager)).rejects.toMatchObject({
          code: "forbidden",
        });
        expect(check.domain).toMatchObject({ ownership: "verified", providerReady: false });
        const to = "early@example.test";
        const input = { ...message, from: "a@ses.test", to };
        await expect(service.emails.send(input, ctx)).rejects.toMatchObject({ code: "forbidden" });
        for (const record of check.provider) dns.set(record.name, [record.expected]);
        expect((await service.domains.provision(domain.id, ctx)).domain.providerReady).toBe(true);
        await expect(api().emails.send(input, ctx)).rejects.toMatchObject({ code: "forbidden" });
        const { id } = await service.emails.send(input, ctx);
        const [recipient] = (await service.emails.get(id, ctx)).recipients;
        if (!recipient) throw new Error("missing recipient");
        const messageId = crypto.randomUUID();
        const response = Promise.withResolvers<{ MessageId: string }>();
        const attempt = Promise.withResolvers<string>();
        sdk.mockImplementationOnce((command: SendEmailCommand) => {
          attempt.resolve(String(command.input.EmailTags?.[0]?.Value));
          return response.promise;
        });
        const pending = service.dispatch?.process(recipient.id);
        const correlationId = await attempt.promise;
        const timestamp = new Date().toISOString();
        const mail = {
          messageId,
          timestamp,
          sendingAccountId: "123456789012",
          destination: [to],
          tags: {
            "ses:configuration-set": [source.configurationSet],
            sendock_attempt: [correlationId],
          },
        };
        function event(detail: object) {
          return parseFeedback(
            JSON.stringify({
              Type: "Notification",
              TopicArn: source.topicArn,
              Message: JSON.stringify({ mail, organizationId: foreign, ...detail }),
            }),
            source,
          );
        }
        const delivered = event({
          eventType: "Delivery",
          delivery: { timestamp, recipients: [to] },
        });
        await expect(
          service.ingest({ ...delivered, address: "wrong@example.test" }),
        ).rejects.toThrow();
        await Promise.all([service.ingest(delivered), service.ingest(delivered)]);
        response.resolve({ MessageId: messageId });
        await pending;
        await service.ingest(event({ eventType: "Send", send: {} }));
        await service.ingest(
          event({
            eventType: "DeliveryDelay",
            deliveryDelay: { timestamp, delayedRecipients: [{ emailAddress: to }] },
          }),
        );
        await expect(service.ingest({ ...delivered, messageId: "wrong" })).rejects.toThrow();
        await service.dispatch?.process(recipient.id);
        expect(sdk).toHaveBeenCalledTimes(3);
        expect((await service.emails.get(id, ctx)).recipients[0]).toMatchObject({
          status: "delivered",
          attempts: 1,
          messageId,
        });
        expect(increment.mock.calls.filter(([s]) => s === "delivered")).toHaveLength(1);
        const path = `/emails/${id}/events`;
        expect((await request(path, "GET", undefined, other.token)).status).toBe(404);
        expect((await request(`${path}?after=-1`)).status).toBe(400);
        const page = eventPage.parse(await (await request(`${path}?limit=2`)).json());
        const next = eventPage.parse(
          await (
            await request(`${path}?after=${page.nextCursor}`, "GET", undefined, ctx.token, true)
          ).json(),
        );
        expect([...page.data, ...next.data].map((e) => e.status)).toEqual([
          "accepted",
          "submitting",
          "delivered",
          "submitted",
          "submitted",
          "deferred",
        ]);
        expect(next.nextCursor).toBeNull();
        expect(JSON.stringify(next)).not.toContain(correlationId);
      } finally {
        client.destroy();
      }
    });

    it("retires refused attempt tags and reconciles an expired retry without a third call", async () => {
      const database = db();
      const service = api();
      const { id } = await service.emails.send({ ...message, to: "retry@example.test" }, ctx);
      const [row] = (await service.emails.get(id, ctx)).recipients;
      if (!row) throw new Error("missing recipient");
      const first = await database.claim(row.id);
      if (!first?.correlationId) throw new Error("missing first attempt");
      await database.finish(first, { status: "deferred", reason: "throttled" }, 0);
      const second = await database.claim(row.id);
      if (!second?.correlationId) throw new Error("missing retry");
      expect(second.correlationId).not.toBe(first.correlationId);
      const event: ProviderEvent = {
        status: "delivered",
        correlationId: second.correlationId,
        messageId: crypto.randomUUID(),
        address: row.address,
        eventId: crypto.randomUUID(),
        occurredAt: new Date(),
      };
      await expect(
        service.ingest({ ...event, correlationId: first.correlationId }),
      ).rejects.toThrow("Unmatched feedback");
      await stack().pool.query("UPDATE sendock.outbox SET run_at=now() WHERE recipient_id=$1", [
        row.id,
      ]);
      expect(await database.claim(row.id)).toBeNull();
      expect((await service.emails.get(id, ctx)).recipients[0]).toMatchObject({
        status: "unknown",
        reason: "handoff_expired",
      });
      await service.ingest(event);
      await database.finish(second, { status: "deferred" }, 0);
      expect(await database.claim(row.id)).toBeNull();
      expect((await service.emails.get(id, ctx)).recipients[0]).toMatchObject({
        status: "delivered",
        attempts: 2,
        messageId: event.messageId,
      });
      expect((await service.emails.events(id, {}, ctx)).data.map((e) => e.status)).toEqual([
        "accepted",
        "submitting",
        "deferred",
        "submitting",
        "unknown",
        "delivered",
      ]);
    });

    it("reconciles unknown handoffs, retains soft bounces and scopes hard bounce and complaint blocks", async () => {
      const service = api();
      const database = db();
      const before = (await service.usage.summary(ctx)).today;
      const addresses = [
        "hard@example.test",
        "soft@example.test",
        "complaint@example.test",
        "delay@example.test",
      ];
      const { id } = await service.emails.send({ ...message, to: addresses }, ctx);
      const { recipients } = await service.emails.get(id, ctx);
      for (const [position, row] of recipients.entries()) {
        const delivery = await database.claim(row.id);
        if (!delivery?.correlationId) throw new Error("missing attempt");
        const messageId = crypto.randomUUID();
        await database.finish(
          delivery,
          position === 0
            ? { status: "unknown", reason: "ambiguous" }
            : { status: "submitted", messageId },
          5,
        );
        const base = {
          correlationId: delivery.correlationId,
          address: row.address,
          messageId,
          occurredAt: new Date(),
          eventId: crypto.randomUUID(),
        };
        const outcome: ProviderEvent =
          position === 2
            ? { ...base, status: "complained", reason: "complaint" }
            : position === 3
              ? { ...base, status: "deferred", reason: "provider_delay" }
              : { ...base, status: "bounced", reason: position ? "soft_bounce" : "hard_bounce" };
        if (position === 0) {
          expect((await service.emails.get(id, ctx)).recipients[0]?.status).toBe("unknown");
          await stack().pool.query(
            "ALTER TABLE sendock.suppressions ADD CONSTRAINT test_reject CHECK(false) NOT VALID",
          );
          try {
            await expect(service.ingest(outcome)).rejects.toThrow();
          } finally {
            await stack().pool.query(
              "ALTER TABLE sendock.suppressions DROP CONSTRAINT test_reject",
            );
          }
          expect((await service.emails.get(id, ctx)).recipients[0]?.status).toBe("unknown");
        }
        await service.ingest(outcome);
        await service.ingest(outcome);
        if (position === 2) await service.ingest({ ...base, eventId: "late", status: "delivered" });
        expect(await database.claim(row.id)).toBeNull();
        if (position === 0) {
          const block = (await service.suppressions.list({}, ctx)).data.find(
            (s) => s.recipientId === row.id,
          );
          if (!block) throw new Error("missing block");
          const denied = await service.emails.send({ ...message, to: row.address }, ctx);
          expect((await service.emails.get(denied.id, ctx)).status).toBe("suppressed");
          await service.suppressions.remove(block.id, ctx);
          await service.ingest(outcome);
        }
      }
      const result = await service.emails.get(id, ctx);
      expect(result.recipients.map((row) => row.status)).toEqual([
        "bounced",
        "bounced",
        "complained",
        "deferred",
      ]);
      const { today, reputation } = await service.usage.summary(ctx);
      expect(today).toMatchObject({
        submitted: before.submitted + 4,
        billable: before.billable + 4,
        bounced: before.bounced + 2,
        hardBounced: before.hardBounced + 1,
        complained: before.complained + 1,
        unknown: before.unknown,
      });
      expect(reputation.complaintRate).toBe(today.complained / today.submitted);
      expect(reputation.hardBounceRate).toBe(today.hardBounced / today.submitted);
      const again = await service.emails.send({ ...message, to: addresses }, ctx);
      expect((await service.emails.get(again.id, ctx)).recipients.map((row) => row.status)).toEqual(
        ["accepted", "accepted", "suppressed", "accepted"],
      );
      const blocks = (await service.suppressions.list({}, ctx)).data.filter(
        (s) => s.reason !== "manual",
      );
      expect(blocks.map((b) => b.reason).sort()).toEqual(["complaint", "hard_bounce"]);
      expect((await service.suppressions.list({}, other)).data).toEqual([]);
    });
  });
}
