import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { acceptance, email } from "@sendock/contracts";
import { createSendock, digest, type Outcome } from "@sendock/core";
import { migrateDatabase, postgresDatabase } from "@sendock/database";
import { bullQueue, webhookQueue } from "@sendock/queue";
import { afterAll, beforeAll, expect, it } from "vitest";
import { webhookTests } from "./webhooks.js";
import { retentionTests } from "./retention.js";
import { usageTests } from "./usage.js";
import { feedbackTests } from "./feedback.js";
import { managementTests } from "./management.js";
import { compose, start, token } from "./compose.js";

import { dashboardTests } from "./dashboard.js";

let stack: Awaited<ReturnType<typeof start>>;
const msg = {
  from: "hello@sendock.test",
  to: "one@example.test",
  subject: "Local receipt",
  text: "Mailpit only",
};
function post(url: string, input: unknown, key: string, secret = token) {
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${secret}`,
      "Idempotency-Key": key,
    },
    body: typeof input === "string" ? input : JSON.stringify(input),
  });
}
function read(url: string, id: string, secret = token) {
  return fetch(`${url}/${id}`, { headers: { authorization: `Bearer ${secret}` } });
}
async function get(url: string, id: string) {
  const r = await read(url, id);
  expect(r.status).toBe(200);
  return email.parse(await r.json());
}
async function submit(url: string, input: unknown, key: string, secret = token) {
  const r = await post(url, input, key, secret);
  expect(r.status).toBe(202);
  return acceptance.parse(await r.json()).id;
}
async function inbox() {
  const data = await (await fetch(`${stack.mailpit}/messages`)).json();
  return data.messages as { ID: string; Subject: string; To: { Address: string }[] }[];
}
async function waitFor(url: string, id: string, status: string) {
  await expect.poll(async () => (await get(url, id)).status, { timeout: 20000 }).toBe(status);
}
beforeAll(async () => {
  stack = await start();
  await migrateDatabase(stack.pool); // Repeat migration is a no-op.
}, 260000);
afterAll(async () => {
  try {
    await stack?.close();
  } finally {
    compose("down", "-v", "--rmi", "local");
  }
}, 90000);

it("isolates embedded installations sharing one Redis database", async () => {
  const url = `redis://${compose("port", "redis", "6379")}`;
  for (const factory of [bullQueue, webhookQueue]) {
    expect(() => factory(url, undefined, { prefix: "" })).toThrow("Invalid queue prefix");
    const queues = ["one", "two"].map((prefix) => factory(url, undefined, { prefix }));
    const job = randomUUID();
    const received: string[] = [];
    const workers: Array<{ close(): Promise<void> }> = [];
    try {
      // Publish before either worker starts: sharing a prefix would deduplicate one job.
      await Promise.all(queues.map((queue) => queue.publish([job])));
      for (const [i, queue] of queues.entries())
        workers.push(
          queue.consume(async (id) => {
            received[i] = id;
          }, 1),
        );
      await expect.poll(() => received).toEqual([job, job]);
    } finally {
      await Promise.all(workers.map((worker) => worker.close()));
      await Promise.all(queues.map((queue) => queue.close()));
    }
  }
});

it("both hosts share acceptance, cross-host idempotency, SMTP and GET", async () => {
  const { api, embedded, mailpit } = stack;
  const ids = await Promise.all(
    Array.from({ length: 10 }, (_, i) => submit(i % 2 ? api : embedded, msg, "shared")),
  );
  const id = acceptance.parse({ id: ids[0] }).id;
  expect(new Set(ids).size).toBe(1);
  expect((await post(api, { ...msg, subject: "different" }, "shared")).status).toBe(409);
  const second = await submit(
    embedded,
    { ...msg, to: ["two@example.test", "three@example.test"], subject: "Embedded" },
    "other",
  );
  const standalone = await submit(api, { ...msg, subject: "Standalone" }, "standalone");
  await Promise.all([
    waitFor(embedded, id, "submitted"),
    waitFor(api, second, "submitted"),
    waitFor(embedded, standalone, "submitted"),
  ]);
  const messages = await inbox();
  expect(messages).toHaveLength(4);
  expect(messages.every((m) => m.To.length === 1)).toBe(true);
  expect(
    messages
      .filter((m) => m.Subject === "Embedded")
      .map((m) => m.To[0]?.Address)
      .sort(),
  ).toEqual(["three@example.test", "two@example.test"]);
  const receipt = messages.find((m) => m.Subject === msg.subject);
  expect(receipt).toBeDefined();
  const captured = await (await fetch(`${mailpit}/message/${receipt?.ID}`)).json();
  expect(captured.Text.trim()).toBe(msg.text);
  expect((await get(api, second)).recipients.map((r) => r.attempts)).toEqual([1, 1]);
}, 30000);

it("CLI checks Compose and follows a Mailpit send without exposing recipient data", async () => {
  function cli(...args: string[]) {
    const output = execFileSync(process.execPath, ["apps/tools/dist/cli.js", "--json", ...args], {
      encoding: "utf8",
      env: {
        SENDOCK_DEV_KEY: token,
        API_HOST_PORT: new URL(stack.api).port,
        MAILPIT_HOST_PORT: new URL(stack.mailpit).port,
      },
    });
    expect(output).not.toContain("reader@example.test");
    return JSON.parse(output);
  }
  expect(cli("doctor")).toMatchObject({ api: true, mailpit: true, devKey: true });
  const { id } = cli("send", "--idempotency-key", "cli-test");
  expect(cli("send", "--idempotency-key", "cli-test").id).toBe(id);
  await waitFor(stack.api, id, "submitted");
  expect(cli("status", id)).toMatchObject({
    id,
    status: "submitted",
    recipients: [{ attempts: 1 }],
  });
  expect((await inbox()).filter((m) => m.Subject === "Sendock test")).toHaveLength(1);
}, 30000);

it("rejects invalid requests and rolls back a key reserved before sender validation", async () => {
  const { api, embedded } = stack;
  expect((await post(api, msg, "x", "bad")).status).toBe(401);
  expect((await post(embedded, "{", "x")).status).toBe(400);
  expect((await post(api, { ...msg, to: "not an email" }, "x")).status).toBe(400);
  expect((await post(api, { ...msg, organizationId: crypto.randomUUID() }, "x")).status).toBe(400);
  expect((await post(api, msg, "bad key")).status).toBe(400);
  expect((await post(api, { ...msg, text: "x".repeat(270000) }, "x")).status).toBe(413);
  expect((await read(api, "invalid")).status).toBe(400);
  expect((await post(api, { ...msg, from: "me@sub.sendock.test" }, "rollback")).status).toBe(403);
  const id = await submit(api, msg, "rollback");
  await waitFor(api, id, "submitted");
});

it("leaves no partial acceptance if the final outbox insert fails", async () => {
  const { pool, api } = stack;
  await pool.query(
    "ALTER TABLE sendock.outbox ADD CONSTRAINT test_failure CHECK (false) NOT VALID",
  );
  try {
    const response = await post(api, { ...msg, subject: "Atomic" }, "atomic");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: "internal_error" } });
    expect(
      (await pool.query("SELECT id FROM sendock.emails WHERE subject='Atomic'")).rowCount,
    ).toBe(0);
    expect(
      (await pool.query("SELECT key FROM sendock.idempotency WHERE key='atomic'")).rowCount,
    ).toBe(0);
  } finally {
    await pool.query("ALTER TABLE sendock.outbox DROP CONSTRAINT test_failure");
  }
});

it("isolates reads, sender domains and idempotency keys; honors permissions and revocation", async () => {
  const { api, embedded, pool } = stack;
  const other = randomBytes(32).toString("hex");
  const org = crypto.randomUUID();
  await pool.query("INSERT INTO sendock.organizations VALUES ($1,'Second')", [org]);
  await pool.query("INSERT INTO sendock.domains VALUES ('other.test',$1,now())", [org]);
  await pool.query("INSERT INTO sendock.api_keys VALUES ($1,$2,ARRAY['emails:send'],null)", [
    digest(other),
    org,
  ]);
  const first = await submit(api, msg, "tenant");
  expect((await read(embedded, first, other)).status).toBe(403);
  await pool.query(
    "UPDATE sendock.api_keys SET permissions=ARRAY['emails:send','emails:read'] WHERE organization_id=$1",
    [org],
  );
  expect((await read(embedded, first, other)).status).toBe(404);
  expect((await post(api, msg, "tenant", other)).status).toBe(403);
  const second = await submit(embedded, { ...msg, from: "hello@other.test" }, "tenant", other);
  expect(second).not.toBe(first);
  expect((await read(api, second)).status).toBe(404);
  await pool.query("UPDATE sendock.api_keys SET revoked_at=now() WHERE organization_id=$1", [org]);
  expect((await read(api, second, other)).status).toBe(401);
  expect((await post(embedded, msg, "revoked", other)).status).toBe(401);
  await waitFor(api, first, "submitted");
}, 30000);

it("recovers a lost BullMQ job and quarantines a crashed handoff without resending it", async () => {
  const { api, embedded, pool } = stack;
  compose("stop", "worker");
  let started = false;
  try {
    const db = postgresDatabase(pool);
    const lost = await submit(api, { ...msg, subject: "Recovered" }, "lost");
    const stale = await submit(embedded, { ...msg, subject: "Ambiguous" }, "stale");
    const {
      rows: [{ id }],
    } = await pool.query("SELECT id FROM sendock.recipients WHERE email_id=$1", [stale]);
    expect(await db.claim(id)).not.toBeNull();
    expect(await db.claim(id)).toBeNull();
    expect((await get(api, lost)).status).toBe("accepted");
    const queue = bullQueue(`redis://${compose("port", "redis", "6379")}`);
    try {
      await queue.publish(await db.reserveBatch());
    } finally {
      await queue.close();
    }
    expect(
      Number(compose("exec", "-T", "redis", "redis-cli", "llen", "bull:sendock-dispatch:wait")),
    ).toBeGreaterThan(0);
    compose("exec", "-T", "redis", "redis-cli", "flushdb");
    await pool.query(
      "UPDATE sendock.outbox SET run_at=now(),relay_at=now() WHERE recipient_id=$1",
      [id],
    );
    compose("start", "worker");
    started = true;
    await Promise.all([waitFor(embedded, lost, "submitted"), waitFor(api, stale, "unknown")]);
    const messages = await inbox();
    expect(messages.filter((m) => m.Subject === "Recovered")).toHaveLength(1);
    expect(messages.some((m) => m.Subject === "Ambiguous")).toBe(false);
  } finally {
    if (!started) compose("start", "worker");
  }
}, 90000);

it("serializes duplicate claims and bounds safe retries independently per recipient", async () => {
  const { api, pool } = stack;
  compose("stop", "worker");
  try {
    const database = postgresDatabase(pool);
    const outcomes: Record<string, Outcome> = {
      "ok@example.test": "submitted",
      "bad@example.test": "failed",
      "slow@example.test": "deferred",
    };
    const id = await submit(
      api,
      { ...msg, to: [...Object.keys(outcomes), "lost@example.test"] },
      "mixed",
    );
    const queue = bullQueue(`redis://${compose("port", "redis", "6379")}`);
    try {
      let calls = 0;
      const client = createSendock({
        database,
        queue,
        provider: {
          async send({ to }) {
            calls++;
            const outcome = outcomes[to];
            if (!outcome) throw new Error("Connection lost");
            return outcome;
          },
        },
      });
      const { rows } = await pool.query(
        "SELECT id FROM sendock.recipients WHERE email_id=$1 ORDER BY position",
        [id],
      );
      const run = (recipientId: string) => client.dispatch?.process(recipientId);
      await Promise.all(rows.flatMap((r) => [run(r.id), run(r.id)]));
      expect(calls).toBe(4);
      expect((await get(api, id)).status).toBe("processing");
      const slow = rows[2].id;
      await run(slow);
      expect(calls).toBe(4);
      for (let i = 0; i < 3; i++) {
        await pool.query("UPDATE sendock.outbox SET run_at=now() WHERE recipient_id=$1", [slow]);
        await run(slow);
      }
      const result = await get(api, id);
      expect(result.status).toBe("partial");
      expect(result.recipients.map((r) => [r.status, r.attempts])).toEqual([
        ["submitted", 1],
        ["failed", 1],
        ["failed", 4],
        ["unknown", 1],
      ]);
      expect(
        (
          await pool.query("SELECT status FROM sendock.events WHERE recipient_id=$1 ORDER BY id", [
            slow,
          ])
        ).rows.map((r) => r.status),
      ).toEqual([
        "accepted",
        "submitting",
        "deferred",
        "submitting",
        "deferred",
        "submitting",
        "deferred",
        "submitting",
        "failed",
      ]);
      expect(
        (await pool.query("SELECT * FROM sendock.outbox WHERE recipient_id=$1", [slow])).rowCount,
      ).toBe(0);
    } finally {
      await queue.close();
    }
  } finally {
    compose("start", "worker");
  }
}, 60000);

retentionTests(() => stack);
managementTests(() => stack);
feedbackTests(() => stack);
usageTests(() => stack);
webhookTests(() => stack);
dashboardTests(() => stack);

it("delivers opted-in marketing to Mailpit and follows its private unsubscribe path", async () => {
  const { pool, api, mailpit } = stack;
  const org = randomUUID(),
    secret = randomUUID();
  await pool.query("insert into sendock.organizations(id,name) values($1,'Marketing fixture')", [
    org,
  ]);
  await pool.query(
    "insert into sendock.domains(organization_id,name,verified_at) values ($1,'updates.test',now())",
    [org],
  );
  await pool.query(
    "insert into sendock.api_keys(organization_id,digest,permissions) values ($1,$2,$3)",
    [org, digest(secret), ["marketing:send", "marketing:manage", "contacts:write", "emails:read"]],
  );
  async function change(data: object) {
    const result = await post(
      api.replace(/emails$/, "marketing/change"),
      data,
      randomUUID(),
      secret,
    );
    expect(result.status).toBe(200);
    return result.json();
  }
  const message = {
    ...msg,
    classification: "marketing",
    from: "newsletter@updates.test",
    subject: "Approved fixture",
  };
  const { contacts } = await change({ action: "upsert", contacts: [{ email: msg.to }] });
  await change({
    action: "consent",
    id: contacts[0].id,
    status: "subscribed",
    source: "Mailpit",
    evidence: "fixture",
  });
  await change({
    action: "settings",
    enabled: true,
    sender: message.from,
    monthlyLimit: null,
    reservation: 0,
  });
  const id = await submit(api, message, "opt-in", secret);
  await expect.poll(async () => (await getWithKey()).status, { timeout: 20000 }).toBe("submitted");
  async function getWithKey() {
    return email.parse(await (await read(api, id, secret)).json());
  }
  expect((await getWithKey()).classification).toBe("marketing");
  const captured = (await inbox()).find((m) => m.Subject === message.subject);
  expect(captured).toBeDefined();
  const mail = await (await fetch(`${mailpit}/message/${captured?.ID}`)).json();
  const path = String(mail.Text).match(/\/v1\/marketing\/public\/[\w-]{43}/)?.[0];
  if (!path) throw new Error("Missing preference path");
  // Only follow the path on our disposable API's mapped port.
  const response = await fetch(new URL(path, api), {
    method: "POST",
    body: new URLSearchParams({ "List-Unsubscribe": "One-Click" }),
  });
  expect(response.status).toBe(200);
  expect((await post(api, message, "withdrawn", secret)).status).toBe(403);
}, 30000);
