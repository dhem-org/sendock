import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { permission } from "@sendock/contracts";
import { createSendock } from "@sendock/core";
import { migrateDatabase, postgresDatabase } from "@sendock/database";
import { expressAdapter } from "@sendock/express";
import express from "express";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { compose } from "./compose.js";

it("reserves transactional capacity, isolates claims, and applies one-click opt-out before handoff", async () => {
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  let pool: Pool | undefined;
  try {
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("No listener");
    const base = `http://127.0.0.1:${addr.port}/v1`;
    compose("up", "-d", "--wait", "postgres");
    pool = new Pool({
      connectionString: `postgres://sendock:local-only@${compose("port", "postgres", "5432")}/sendock_dev`,
    });
    await migrateDatabase(pool);
    const org = randomUUID();
    await pool.query("insert into sendock.organizations(id,name) values ($1,'Permission')", [org]);
    await pool.query(
      "insert into sendock.domains(organization_id,name,verified_at) values ($1,'permission.test',now())",
      [org],
    );
    const options = { marketingUrl: `${base}/marketing/public` };
    const database = postgresDatabase(pool, options);
    const api = createSendock({
      database,
      auth: async (token) => ({
        organizationId: org,
        permissions: token === "admin" ? [...permission.options] : ["emails:send"],
      }),
    });
    app.use("/v1", expressAdapter(api));
    const ctx = { token: "admin" };
    const from = "updates@permission.test";
    const to = "reader@example.test";
    const message = {
      from,
      to,
      subject: "Local",
      text: "Permission test",
      classification: "marketing" as const,
    };
    const change = api.marketing.change;
    await api.configurePolicy(
      org,
      { monthly: 3, marketing: { enabled: true, reservation: 1 } },
      "operator",
    );
    await change(
      { action: "settings", enabled: true, sender: from, monthlyLimit: null, reservation: 0 },
      ctx,
    );
    const [contact] =
      (await change({ action: "upsert", contacts: [{ email: to }] }, ctx)).contacts ?? [];
    if (!contact) throw new Error("Missing contact");
    await expect(api.emails.send(message, ctx)).rejects.toMatchObject({ code: "forbidden" });
    const consent = {
      action: "consent" as const,
      id: contact.id,
      status: "subscribed" as const,
      source: "local form",
      evidence: "test",
    };
    await change(consent, ctx);
    await expect(api.emails.send(message, { token: "transactional" })).rejects.toMatchObject({
      code: "forbidden",
    });
    const sends = await Promise.allSettled(
      Array.from({ length: 5 }, () => api.emails.send(message, ctx)),
    );
    expect(sends.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    for (const r of sends)
      if (r.status === "rejected") expect(r.reason.code).toBe("quota_exceeded");
    expect(await database.reserveBatch()).toEqual([]);
    const ids = await database.reserveBatch("marketing");
    expect(ids).toHaveLength(2);
    const [first, second] = ids;
    if (!first || !second) throw new Error("Missing jobs");
    expect(await database.claim(first)).toBeNull();
    const delivery = await database.claim(first, undefined, "marketing");
    if (!delivery?.unsubscribeUrl) throw new Error("Missing unsubscribe URL");
    expect(delivery.text).toContain(delivery.unsubscribeUrl);
    await database.finish(delivery, { status: "submitted" }, 0);
    const url = delivery.unsubscribeUrl;
    expect((await fetch(`${url}x`)).status).toBe(404);
    const view = await fetch(url);
    expect(view.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await view.text()).not.toContain(to);
    const status = async () =>
      (await api.marketing.query({ action: "detail", id: contact.id }, ctx)).contacts?.[0]?.status;
    expect(await status()).toBe("subscribed");
    const form = new FormData();
    form.set("List-Unsubscribe", "One-Click");
    for (const body of [form, new URLSearchParams({ "List-Unsubscribe": "One-Click" })])
      expect((await fetch(url, { method: "POST", body })).status).toBe(200);
    expect(await status()).toBe("unsubscribed");
    const receipt = { ...message, classification: "transactional" as const };
    await api.emails.send(receipt, ctx);
    await expect(api.emails.send(receipt, ctx)).rejects.toMatchObject({ code: "quota_exceeded" });
    expect(await database.claim(second, undefined, "marketing")).toBeNull();
    expect((await api.marketing.query({ action: "overview" }, ctx)).settings?.used).toBe(1);
    await expect(database.accept(org, { ...message, to: [to] })).rejects.toMatchObject({
      code: "forbidden",
    });
    await change(consent, ctx);
    const stopped = await api.emails.send(message, ctx);
    await api.configurePolicy(org, { monthly: 3, marketing: { enabled: false } }, "operator");
    await api.configurePolicy(
      org,
      { monthly: 3, marketing: { enabled: true, reservation: 1 } },
      "operator",
    );
    const stale = (await database.get(org, stopped.id))?.recipients[0];
    if (!stale) throw new Error("Missing recipient");
    expect(await database.claim(stale.id, undefined, "marketing")).toBeNull();
    const { id: topicId } = await change({ action: "topic", name: "Announcements" }, ctx);
    if (!topicId) throw new Error("Missing topic");
    await expect(api.emails.send({ ...message, topicId }, ctx)).rejects.toMatchObject({
      code: "forbidden",
    });
    await change({ ...consent, topicId }, ctx);
    const pending = await api.emails.send({ ...message, topicId }, ctx);
    const recipient = (await database.get(org, pending.id))?.recipients[0];
    if (!recipient) throw new Error("Missing recipient");
    await database.history.add(org, to);
    expect(await database.claim(recipient.id, undefined, "marketing")).toBeNull();
    expect((await database.get(org, pending.id))?.status).toBe("suppressed");
  } finally {
    server.close();
    await pool?.end();
    compose("down", "-v");
  }
}, 90000);
