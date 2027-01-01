import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { migrateDatabase, postgresDatabase, retentionBatch, schemaCheck } from "@sendock/database";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { compose, type start } from "./compose.js";

export function retentionTests(stack: () => Awaited<ReturnType<typeof start>>) {
  it("expires only idle data, preserves accounting, replays and late feedback across restore", async () => {
    const { pool: admin, connectionString } = stack();
    const name = `expiry_${randomUUID().replaceAll("-", "")}`;
    const url = new URL(connectionString);
    url.pathname = `/${name}`;
    const pool = new Pool({ connectionString: url.href });
    await admin.query(`CREATE DATABASE ${name}`);
    try {
      await migrateDatabase(pool);
      const db = postgresDatabase(pool);
      const org = randomUUID(),
        endpoint = randomUUID();
      const message = {
        from: "a@expiry.test",
        to: ["b@example.test"],
        subject: "Private",
        text: "body",
        html: "<p>body</p>",
      };
      await pool.query("INSERT INTO sendock.organizations(id,name) VALUES ($1,'Retention')", [org]);
      await pool.query(
        "INSERT INTO sendock.domains(organization_id,name,verified_at) VALUES ($1,'expiry.test',now())",
        [org],
      );
      const hooks = db.webhooks;
      if (!hooks) throw new Error("Missing webhooks");
      await hooks.create(
        org,
        endpoint,
        { url: "https://receiver.test", events: ["email.delivered", "email.complained"] },
        "fixture",
      );
      // Age intake before metering so late feedback must settle on that same UTC day.
      await pool.query(
        "ALTER TABLE sendock.emails ALTER COLUMN created_at SET DEFAULT now()-interval '10 days'",
      );
      const request = { key: "original", hash: "original-hash" };
      const { id } = await db.accept(org, message, request);
      const pending = await db.accept(org, message);
      const recipient = async (email: string) =>
        (await pool.query("SELECT id FROM sendock.recipients WHERE email_id=$1", [email])).rows[0]
          .id;
      const delivery = await db.claim(await recipient(id));
      const active = await db.claim(await recipient(pending.id));
      if (!delivery?.correlationId || !active) throw new Error("Missing handoff");
      await db.finish(delivery, { status: "unknown", reason: "ambiguous" }, 0);
      const feedback = {
        correlationId: delivery.correlationId,
        messageId: randomUUID(),
        eventId: randomUUID(),
        address: delivery.to,
        status: "delivered" as const,
        occurredAt: new Date(),
      };
      expect(await db.history.ingest(feedback)).toBe(true);
      const failed = await hooks.test(org, endpoint);
      const replay = await hooks.test(org, endpoint);
      const sending = await hooks.test(org, endpoint);
      if (!failed || !replay || !sending) throw new Error("Missing deliveries");
      for (const job of [failed, replay, sending]) {
        await hooks.claim(job.id, 1);
        if (job !== sending)
          await hooks.finish(job.id, 1, { httpStatus: 500, error: "http" }, null);
      }
      await pool.query(`UPDATE sendock.events SET created_at=now()-interval '10 days';
        UPDATE sendock.webhook_deliveries SET created_at=now()-interval '10 days', terminal_at=terminal_at-interval '10 days'`);
      await hooks.replay(org, replay.id);
      const audit = async () =>
        (
          await pool.query(`SELECT recipient_id, category, day, event_id, amount
        FROM sendock.usage_ledger JOIN sendock.usage_daily USING (organization_id,day,category)
        ORDER BY recipient_id, category`)
        ).rows;
      const before = await audit();
      const timeline = () => db.history.events(org, id, { limit: 20 });
      const original = await timeline();
      expect(original).toHaveLength(4);
      const policy = { batch: 10, contentDays: 2, historyDays: 5, webhookDays: 7, apply: true };
      const none = { content: 0, history: 0, webhooks: 0, retiredSecrets: 0 };
      await hooks.change(org, endpoint, { rotate: "replacement" });
      const credentials = async () =>
        (
          await pool.query(
            "SELECT secret, previous_secret, previous_until IS NULL AS cleared FROM sendock.webhooks WHERE id=$1",
            [endpoint],
          )
        ).rows[0];
      const overlap = { secret: "replacement", previous_secret: "fixture", cleared: false };
      expect(await retentionBatch(pool, { batch: 1, apply: true, webhookDays: 15 })).toEqual(none);
      expect(await credentials()).toEqual(overlap);
      await pool.query(
        "UPDATE sendock.webhooks SET previous_until=now()-interval '10 days' WHERE id=$1",
        [endpoint],
      );
      expect(await retentionBatch(pool, { batch: 1, apply: true })).toEqual(none);
      await expect(retentionBatch(pool, { ...policy, historyDays: 0 })).rejects.toThrow();
      const preview = execFileSync(process.execPath, ["apps/runtime/dist/retention.js"], {
        env: {
          DATABASE_URL: url.href,
          SENDOCK_CONTENT_DAYS: "2",
          SENDOCK_HISTORY_DAYS: "5",
          SENDOCK_WEBHOOK_DAYS: "7",
        },
        encoding: "utf8",
      });
      expect(JSON.parse(preview)).toMatchObject({
        apply: false,
        content: 1,
        history: 4,
        webhooks: 1,
        retiredSecrets: 1,
      });
      expect(await credentials()).toEqual(overlap);
      expect(await timeline()).toEqual(original);
      expect(await retentionBatch(pool, { ...policy, organizationId: randomUUID() })).toEqual(none);
      expect(
        await retentionBatch(pool, { ...policy, organizationId: org, batch: 1, historyDays: 15 }),
      ).toEqual({
        content: 1,
        history: 0,
        webhooks: 1,
        retiredSecrets: 1,
      });
      expect(await credentials()).toEqual({
        secret: "replacement",
        previous_secret: null,
        cleared: true,
      });
      expect(await retentionBatch(pool, { ...policy, organizationId: org, batch: 2 })).toEqual({
        ...none,
        history: 2,
      });
      expect(await retentionBatch(pool, policy)).toEqual({ ...none, history: 2 });
      expect(await retentionBatch(pool, policy)).toEqual(none);
      expect(await timeline()).toEqual([]);
      expect((await db.get(org, id))?.subject).toBe("[expired]");
      expect(
        (
          await pool.query("SELECT subject,body_text,body_html FROM sendock.emails WHERE id=$1", [
            pending.id,
          ])
        ).rows[0],
      ).toEqual({ subject: message.subject, body_text: message.text, body_html: message.html });
      expect(await db.history.events(org, pending.id, { limit: 20 })).toHaveLength(2);
      expect(await hooks.delivery(org, failed.id)).toBeNull();
      expect(
        (await pool.query("SELECT count(*)::int AS n FROM sendock.webhook_attempts")).rows[0].n,
      ).toBe(2);
      expect((await hooks.delivery(org, replay.id))?.status).toBe("pending");
      expect((await hooks.delivery(org, sending.id))?.status).toBe("sending");
      expect(await audit()).toEqual(before);

      // Restore to an empty database, without starting either process on the copy.
      const copy = `${name}_copy`;
      await admin.query(`CREATE DATABASE ${copy}`);
      url.pathname = `/${copy}`;
      const restored = new Pool({ connectionString: url.href });
      try {
        compose(
          "exec",
          "-T",
          "postgres",
          "sh",
          "-ec",
          `pg_dump -U sendock -Fc -n sendock ${name} | pg_restore -U sendock -d ${copy} --no-owner --no-privileges --single-transaction`,
        );
        await schemaCheck()(restored);
        const after = postgresDatabase(restored);
        expect(await after.accept(org, message, request)).toEqual({ id, replayed: true });
        expect(await after.history.ingest(feedback)).toBe(false);
        expect(
          await after.history.ingest({
            ...feedback,
            eventId: randomUUID(),
            status: "complained",
            reason: "complaint",
          }),
        ).toBe(true);
        expect(await after.history.events(org, id, { limit: 20 })).toHaveLength(1);
        expect(await after.history.list(org, { limit: 20 })).toHaveLength(1);
        expect(await after.webhooks?.deliveries(org, endpoint, { limit: 20 })).toHaveLength(4);
        expect(
          (
            await restored.query(`WITH facts AS (SELECT organization_id,day,category,count(*) AS n FROM sendock.usage_ledger GROUP BY 1,2,3)
          SELECT 1 FROM facts FULL JOIN sendock.usage_daily USING (organization_id,day,category) WHERE n IS DISTINCT FROM amount`)
          ).rows,
        ).toEqual([]);
        expect(
          (
            await restored.query(
              "SELECT count(DISTINCT day)::int AS days FROM sendock.usage_ledger",
            )
          ).rows[0].days,
        ).toBe(1);
        await restored.query("UPDATE sendock.__drizzle_migrations SET hash='drift' WHERE id=1");
        await expect(migrateDatabase(restored)).rejects.toThrow("Incompatible migration history");
      } finally {
        await restored.end();
        await admin.query(`DROP DATABASE ${copy}`);
      }
    } finally {
      await pool.end();
      await admin.query(`DROP DATABASE ${name}`);
    }
  }, 30000);
}
