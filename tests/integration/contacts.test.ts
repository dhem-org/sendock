import { randomBytes, randomUUID } from "node:crypto";
import { marketingResult, resourceId, type SegmentFilter } from "@sendock/contracts";
import { digest } from "@sendock/core";
import { type HostHooks, migrateDatabase, postgresDatabase } from "@sendock/database";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { compose } from "./compose.js";

let pool: Pool;
const marketingUrl = "https://preferences.example.test/marketing/public";
function store(hooks?: HostHooks) {
  const { contacts } = postgresDatabase(pool, { marketingUrl }, hooks);
  if (!contacts) throw new Error("Missing contacts store");
  return contacts;
}
async function organization() {
  const id = randomUUID();
  await pool.query("insert into sendock.organizations(id,name) values ($1,'Contacts test')", [id]);
  return id;
}
beforeAll(async () => {
  compose("up", "-d", "--wait", "postgres");
  pool = new Pool({
    connectionString: `postgres://sendock:local-only@${compose("port", "postgres", "5432")}/sendock_dev`,
  });
  await migrateDatabase(pool);
}, 90000);
afterAll(async () => {
  try {
    await pool?.end();
  } finally {
    compose("down", "-v");
  }
}, 60000);

it("merges canonical imports, filters typed properties and scopes pages, audiences and saved segments", async () => {
  const db = store();
  const org = await organization();
  const other = await organization();
  const email = "a@example.test";
  const imported = await db.change(org, {
    action: "upsert",
    contacts: [
      { email, firstName: "Ana", properties: { score: 10 }, metadata: { vip: true } },
      { email: email.toUpperCase(), tags: ["news"] },
      { email: "b@example.test", properties: { score: "20" } },
      { email: "c@example.test" },
    ],
  });
  expect(imported.count).toBe(3);
  const updated = await db.change(org, {
    action: "upsert",
    contacts: [{ email, lastName: "Lee" }],
  });
  const id = resourceId.parse(updated.contacts?.[0]?.id);
  expect(updated.contacts?.[0]).toMatchObject({
    firstName: "Ana",
    lastName: "Lee",
    tags: ["news"],
    properties: { score: 10 },
    metadata: { vip: true },
    status: "pending",
  });
  const page = { action: "list", limit: 1, sort: "email", direction: "asc" } as const;
  const first = await db.query(org, page);
  expect(first.contacts?.[0]?.id).toBe(id);
  const next = await db.query(org, { ...page, cursor: resourceId.parse(first.cursor) });
  expect(next.count).toBeUndefined();
  expect(next.contacts?.[0]?.email).toBe("b@example.test");
  expect((await db.query(org, { action: "list", search: "ANA lee" })).count).toBe(1);
  await expect(db.query(other, { action: "detail", id })).rejects.toMatchObject({
    code: "not_found",
  });
  const audienceId = resourceId.parse(
    (await db.change(org, { action: "audience", name: "Readers" })).id,
  );
  const membership = { action: "membership" as const, ids: [id], audienceId, member: true };
  await expect(db.change(other, membership)).rejects.toMatchObject({
    code: "not_found",
  });
  await db.change(org, membership);
  const filter: SegmentFilter = {
    join: "or",
    groups: [
      {
        join: "and",
        conditions: [
          { field: "tag", value: "news" },
          { field: "audience", value: audienceId },
        ],
      },
      {
        join: "or",
        conditions: [
          { field: "property", key: "score", op: "gt", value: 8 },
          { field: "email", op: "eq", value: "c@example.test" },
        ],
      },
    ],
  };
  const segment = await db.change(org, { action: "segment", name: "Preview", filter });
  expect((await db.query(org, { action: "list", filter })).count).toBe(2);
  const overview = marketingResult.parse(await db.query(org, { action: "overview" }));
  expect(overview.count).toBe(3);
  expect(overview.segments).toEqual([{ id: segment.id, name: "Preview", filter }]);
  expect(overview.audiences?.[0]?.count).toBe(1);
  await db.change(org, { action: "remove", kind: "audience", id: audienceId });
  expect((await db.query(org, { action: "detail", id })).audiences).toEqual([]);
});

it("serializes growth limits, rejects the entire over-limit batch and still permits edits and opt-outs", async () => {
  const org = await organization();
  let contactLimit = 1;
  const db = store({
    marketing: async () => ({
      enabled: false,
      contactLimit,
      monthlyLimit: 30,
      reservation: 5,
      sharedLimit: 25,
      periodUsed: 8,
    }),
  });
  const create = (email: string) => db.change(org, { action: "upsert", contacts: [{ email }] });
  const raced = await Promise.allSettled([create("a@example.test"), create("b@example.test")]);
  expect(raced.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const winner = (await db.query(org, { action: "list" })).contacts?.[0];
  if (!winner) throw new Error("Expected winning contact");
  contactLimit = 0;
  await expect(
    db.change(org, {
      action: "upsert",
      contacts: [{ email: winner.email, lastName: "not saved" }, { email: "new@example.test" }],
    }),
  ).rejects.toMatchObject({ code: "quota_exceeded" });
  expect((await create(winner.email)).contacts?.[0]?.lastName).toBe("");
  await db.change(org, {
    action: "consent",
    id: winner.id,
    status: "unsubscribed",
    source: "support",
    evidence: "ticket",
  });
  await db.change(org, {
    action: "settings",
    enabled: true,
    sender: "sender@example.test",
    monthlyLimit: 42,
    reservation: 3,
  });
  expect((await db.query(org, { action: "overview" })).settings).toMatchObject({
    contactLimit: 0,
    available: false,
    monthlyLimit: 20,
    reservation: 5,
    used: 8,
  });
});

it("consumes scoped confirmations once, protects preferences and preserves opt-outs through erasure", async () => {
  const db = store();
  const org = await organization();
  const email = "reader@example.test";
  const upsert = () => db.change(org, { action: "upsert", contacts: [{ email }] });
  const id = resourceId.parse((await upsert()).contacts?.[0]?.id);
  const topic = resourceId.parse(
    (await db.change(org, { action: "topic", name: "Release notes" })).id,
  );
  const pending = {
    action: "consent",
    id,
    status: "pending",
    source: "web",
    evidence: "signup",
  } as const;
  const link = async () => {
    const { confirmationUrl } = await db.change(org, pending);
    if (!confirmationUrl?.startsWith(`${marketingUrl}/`))
      throw new Error("Missing confirmation URL");
    return confirmationUrl.slice(marketingUrl.length + 1);
  };
  const stale = await link();
  const token = await link();
  await expect(db.public(stale, "confirm", [])).rejects.toMatchObject({ code: "not_found" });
  expect(await db.public(token, "view", [])).toEqual({ id });
  await expect(db.public(token, "preferences", [topic])).rejects.toMatchObject({
    code: "not_found",
  });
  const confirmations = await Promise.allSettled([
    db.public(token, "confirm", []),
    db.public(token, "confirm", []),
  ]);
  expect(confirmations.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const preferences = randomBytes(32).toString("base64url");
  await pool.query(
    "insert into sendock.contact_tokens(organization_id,contact_id,digest) values($1,$2,$3)",
    [org, id, digest(preferences)],
  );
  await expect(db.public(preferences, "confirm", [])).rejects.toMatchObject({ code: "not_found" });
  expect(await db.public(preferences, "view", [])).toEqual({
    topics: [{ id: topic, name: "Release notes", subscribed: false }],
  });
  await db.public(preferences, "preferences", [topic]);
  const detail = marketingResult.parse(await db.query(org, { action: "detail", id }));
  expect(detail.topics?.[0]?.subscribed).toBe(true);
  expect(detail.contacts?.[0]?.status).toBe("subscribed");
  expect(detail.history?.map((h) => h.evidence)).toEqual([
    "preferences",
    "confirm",
    "signup",
    "signup",
  ]);
  const obsolete = await link();
  await db.public(preferences, "unsubscribe", []);
  await db.public(preferences, "unsubscribe", []);
  const afterOptOut = await db.query(org, { action: "detail", id });
  expect(afterOptOut.history?.filter((e) => e.evidence === "unsubscribe")).toHaveLength(1);
  await expect(db.public(obsolete, "confirm", [])).rejects.toMatchObject({ code: "not_found" });
  await db.public(preferences, "preferences", []);
  expect((await upsert()).contacts?.[0]?.status).toBe("unsubscribed");
  await db.change(org, { action: "delete", ids: [id] });
  await expect(db.public(preferences, "view", [])).rejects.toMatchObject({ code: "not_found" });
  expect((await db.query(org, { action: "overview" })).count).toBe(0);
  const restored = (await upsert()).contacts?.[0];
  expect(restored?.status).toBe("unsubscribed");
  const newId = resourceId.parse(restored?.id);
  expect(newId).not.toBe(id);
  expect((await db.query(org, { action: "detail", id: newId })).history).toEqual([]);
  await db.change(org, { ...pending, id: newId, status: "subscribed", evidence: "new permission" });
  expect((await upsert()).contacts?.[0]?.status).toBe("subscribed");
});

it("locks receipts by organization and request, rejecting mismatches without reissuing tokens", async () => {
  const db = store();
  const org = await organization();
  const other = await organization();
  const requestId = randomUUID();
  const create = { action: "topic", name: "Updates", requestId } as const;
  const [one, two] = await Promise.all([db.change(org, create), db.change(org, create)]);
  expect(one.id).toBeTruthy();
  expect(two).toEqual(one);
  expect((await db.change(other, create)).id).not.toBe(one.id);
  await expect(db.change(org, { ...create, name: "Other" })).rejects.toMatchObject({
    code: "idempotency_conflict",
  });
  const email = "subscriber@example.test";
  const contact = await db.change(org, { action: "upsert", contacts: [{ email }] });
  const id = resourceId.parse(contact.contacts?.[0]?.id);
  const invite = {
    action: "consent",
    status: "pending",
    source: "web",
    evidence: email,
    requestId: randomUUID(),
    id,
    topicId: one.id,
  } as const;
  const result = await db.change(org, invite);
  expect(await db.change(org, invite)).toEqual({ id });
  const token = result.confirmationUrl?.split("/").at(-1);
  if (!token) throw new Error("No confirmation token");
  const receipts = await pool.query(
    "select * from sendock.contact_receipts where organization_id=$1",
    [org],
  );
  expect(JSON.stringify(receipts.rows)).not.toContain(email);
  expect(JSON.stringify(receipts.rows)).not.toContain(token);
  await db.public(token, "confirm", []);
  const detail = await db.query(org, { action: "detail", id });
  expect(detail.topics?.[0]?.subscribed).toBe(true);
  expect(detail.contacts?.[0]?.status).toBe("pending");
  expect(detail.history).toHaveLength(2);
  const expired = await db.change(org, { ...invite, requestId: randomUUID() });
  await pool.query(
    "update sendock.contact_tokens set expires_at=now()-interval '1 minute' where organization_id=$1",
    [org],
  );
  await expect(
    db.public(expired.confirmationUrl?.split("/").at(-1) ?? "", "confirm", []),
  ).rejects.toMatchObject({ code: "not_found" });
});
