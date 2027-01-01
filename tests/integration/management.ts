import { apiKey, domain, domainPage, issuedKey, keyPage, verification } from "@sendock/contracts";
import { createSendock, digest, type Grant } from "@sendock/core";
import { postgresDatabase } from "@sendock/database";
import { beforeAll, describe, expect, it } from "vitest";
import { type start, compose, token } from "./compose.js";
import { bootstrap, checkBootstrap } from "./bootstrap.js";

const send = {
  from: "notice@news.test",
  to: "reader@example.test",
  subject: "Management",
  text: "Mailpit",
};
const sending = { name: "Mailer", permissions: ["emails:send" as const] };
type Stack = Awaited<ReturnType<typeof start>>;
type Auth = { token: string };

export function managementTests(stack: () => Stack) {
  describe("domain and credential management", () => {
    let admin: Auth;
    const org = crypto.randomUUID();
    const other = crypto.randomUUID();
    const second = { token: crypto.randomUUID() };
    const records = new Map<string, string[]>();
    const resolver = async (name: string) => records.get(name) ?? [];
    const database = () => postgresDatabase(stack().pool);
    const service = () => createSendock({ database: database(), resolver });
    const host = () =>
      createSendock({
        database: database(),
        resolver,
        auth: async (t) =>
          t === second.token
            ? {
                organizationId: other,
                permissions: ["domains:manage", "keys:manage", "emails:send"],
              }
            : null,
      });
    const http = async (
      path: string,
      method = "GET",
      body?: unknown,
      ctx = admin,
      embedded = false,
    ) => {
      const base = (embedded ? stack().embedded : stack().api).replace(/\/emails$/, "");
      const response = await fetch(base + path, {
        method,
        headers: { authorization: `Bearer ${ctx.token}`, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      expect(response.headers.get("cache-control")).toBe("no-store");
      return response;
    };
    async function verified(name: string) {
      const created = await service().domains.register({ name }, admin);
      records.set(created.challenge.name, [created.challenge.expected]);
      const result = verification.parse(await service().domains.verify(created.id, admin));
      expect(result.domain.ownership).toBe("verified");
      return result.domain;
    }
    beforeAll(async () => {
      const { pool, connectionString } = stack();
      await pool.query(
        "INSERT INTO sendock.organizations VALUES ($1,'Administrator'),($2,'Embedded')",
        [org, other],
      );
      admin = await bootstrap(connectionString, org);
    }, 30000);

    it("bootstraps once without overwriting files or logging tokens; upgrades legacy installations", async () => {
      await checkBootstrap(stack().pool, stack().connectionString);
    }, 30000);

    it("shares domain management across hosts; scopes reads, updates, deletion and cursors", async () => {
      const created = await http("/domains", "POST", { name: " NEWS.test. " });
      expect(created.status).toBe(201);
      const d = domain.parse(await created.json());
      expect(d).toMatchObject({ name: "news.test", ownership: "pending", state: "enabled" });
      expect((await http("/domains", "POST", { name: "news.test" })).status).toBe(409);
      expect((await http("/domains", "POST", { name: "*.test" })).status).toBe(400);
      expect((await http("/domains?limit=101")).status).toBe(400);
      expect((await http("/domains", "GET", undefined, { token })).status).toBe(403);
      expect((await http("/emails", "POST", send)).status).toBe(403);
      const path = `/domains/${d.id}`;
      expect(domain.parse(await (await http(path, "GET", undefined, admin, true)).json())).toEqual(
        d,
      );
      const foreign = host().domains;
      await expect(foreign.get(d.id, second)).rejects.toMatchObject({ code: "not_found" });
      await expect(foreign.delete(d.id, second)).rejects.toMatchObject({ code: "not_found" });
      await expect(foreign.verify(d.id, second)).rejects.toMatchObject({ code: "not_found" });
      expect((await foreign.list({}, second)).data).toEqual([]);
      const extra = await verified("other.news.test");
      const first = domainPage.parse(await (await http("/domains?limit=1")).json());
      const next = domainPage.parse(
        await (await http(`/domains?after=${first.nextCursor}`)).json(),
      );
      expect([...first.data, ...next.data].map((row) => row.id).sort()).toEqual(
        [d.id, extra.id].sort(),
      );
      expect(next.nextCursor).toBeNull();
      const disabled = await http(path, "PATCH", { state: "disabled" });
      expect(domain.parse(await disabled.json()).state).toBe("disabled");
      records.set(d.challenge.name, ["wrong"]);
      expect((await service().domains.verify(d.id, admin)).ownership.status).toBe("incorrect");
      records.set(d.challenge.name, [d.challenge.expected]);
      expect((await service().domains.verify(d.id, admin)).domain.state).toBe("disabled");
      expect((await http("/emails", "POST", send)).status).toBe(403);
      expect((await http(path, "PATCH", { state: "enabled" })).status).toBe(200);
      expect((await http(`/domains/${extra.id}`, "DELETE")).status).toBe(204);
      expect((await http(`/domains/${extra.id}`)).status).toBe(404);
    });

    it("serializes ownership claims and rejects stale verification without undoing suspension", async () => {
      const a = service().domains,
        b = host().domains;
      const [one, two] = await Promise.all([
        a.register({ name: "race.test" }, admin),
        b.register({ name: "race.test" }, second),
      ]);
      expect(one.challenge.expected).not.toBe(two.challenge.expected);
      records.set(one.challenge.name, [one.challenge.expected, two.challenge.expected]);
      const results = await Promise.allSettled([a.verify(one.id, admin), b.verify(two.id, second)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.find((r) => r.status === "rejected")).toMatchObject({
        reason: { code: "domain_conflict" },
      });
      if (results[0]?.status === "rejected") {
        await b.delete(two.id, second);
        await a.verify(one.id, admin);
      }
      const pending = Promise.withResolvers<string[]>();
      const started = Promise.withResolvers<void>();
      const slow = createSendock({
        database: database(),
        resolver: () => {
          started.resolve();
          return pending.promise;
        },
      });
      const stale = slow.domains.verify(one.id, admin);
      await started.promise;
      await a.update(one.id, { state: "suspended" }, admin);
      pending.resolve([]);
      await expect(stale).rejects.toMatchObject({ code: "state_conflict" });
      const manager = await service().apiKeys.create(
        { name: "Operator", permissions: ["domains:manage"] },
        admin,
      );
      await expect(a.update(one.id, { state: "enabled" }, manager)).rejects.toMatchObject({
        code: "forbidden",
      });
      await expect(a.delete(one.id, manager)).rejects.toMatchObject({ code: "forbidden" });
      const result = await a.verify(one.id, manager);
      expect(result.domain).toMatchObject({ state: "suspended", ownership: "verified" });
      expect((await http("/emails", "POST", { ...send, from: "a@race.test" })).status).toBe(403);
    });

    it("retains proof on temporary errors but removes it on missing TXT; gates provider readiness", async () => {
      const d = await verified("status.test");
      const input = { ...send, from: "notice@status.test" };
      const outage = createSendock({
        database: database(),
        resolver: async () => {
          throw new Error("DNS offline");
        },
      });
      const check = await outage.domains.verify(d.id, admin);
      expect(check.ownership.status).toBe("temporary_failure");
      expect(check.domain.verifiedAt).toEqual(d.verifiedAt);
      const provider = createSendock({
        database: database(),
        resolver,
        providerDns: (name) => [
          { type: "CNAME", name: `sign.${name}`, expected: "dkim.example.test" },
        ],
      });
      const result = await provider.domains.verify(d.id, admin);
      expect(result.domain).toMatchObject({ ownership: "verified", providerReady: false });
      await expect(service().emails.send(input, admin)).rejects.toMatchObject({
        code: "forbidden",
      });
      await expect(service().domains.verify(d.id, admin)).rejects.toMatchObject({
        code: "state_conflict",
      });
      records.set("sign.status.test", ["dkim.example.test"]);
      expect((await provider.domains.verify(d.id, admin)).domain.providerReady).toBe(true);
      records.delete(d.challenge.name);
      expect((await provider.domains.verify(d.id, admin)).domain.ownership).toBe("pending");
      await expect(service().emails.send(input, admin)).rejects.toMatchObject({
        code: "forbidden",
      });
    });

    it("delegates only effective grants; restricts expiry, cross-tenant targets and rotation", async () => {
      const keys = service().apiKeys;
      const manager = await keys.create({ name: "Issuer", permissions: ["keys:manage"] }, admin);
      const root = (await keys.list({}, admin)).data.find((k) => k.name === "Bootstrap");
      if (!root) throw new Error("Missing root");
      await expect(keys.create(sending, manager)).rejects.toMatchObject({ code: "forbidden" });
      await expect(keys.rotate(root.id, manager)).rejects.toMatchObject({ code: "forbidden" });
      await expect(keys.revoke(root.id, manager)).rejects.toMatchObject({ code: "forbidden" });
      const foreign = host().apiKeys;
      await expect(foreign.get(root.id, second)).rejects.toMatchObject({ code: "not_found" });
      await expect(foreign.rotate(root.id, second)).rejects.toMatchObject({ code: "not_found" });
      await expect(foreign.revoke(root.id, second)).rejects.toMatchObject({ code: "not_found" });
      const domainId = (await verified("delegate.test")).id;
      await expect(foreign.create({ ...sending, domainId }, second)).rejects.toMatchObject({
        code: "not_found",
      });
      const permissions: Grant["permissions"] = ["keys:manage", "emails:send"];
      const temp = await keys.create(
        { name: "Temporary", permissions, expiresAt: new Date(Date.now() + 60000).toISOString() },
        admin,
      );
      await expect(keys.create(sending, temp)).rejects.toMatchObject({ code: "forbidden" });
      await expect(
        keys.create({ ...sending, expiresAt: new Date(Date.now() + 120000).toISOString() }, temp),
      ).rejects.toMatchObject({ code: "forbidden" });
      await stack().pool.query(
        "UPDATE sendock.api_keys SET expires_at=now()-interval '1 second' WHERE id=$1",
        [temp.id],
      );
      expect((await http("/api-keys", "GET", undefined, temp)).status).toBe(401);
      await expect(keys.rotate(temp.id, admin)).rejects.toMatchObject({ code: "state_conflict" });
    });

    it("discloses credentials once; enforces scope, throttles usage writes, rotates and revokes immediately", async () => {
      const d = await verified("scope.test");
      const otherSender = await verified("another.test");
      const input = { ...send, from: "notice@scope.test" };
      const created = await http("/api-keys", "POST", { ...sending, domainId: d.id });
      expect(created.status).toBe(201);
      expect(created.headers.get("cache-control")).toBe("no-store");
      const key = issuedKey.parse(await created.json());
      expect(key.token.startsWith(key.prefix ?? "missing")).toBe(true);
      const path = `/api-keys/${key.id}`;
      const row = (await stack().pool.query("SELECT * FROM sendock.api_keys WHERE id=$1", [key.id]))
        .rows[0];
      expect(row.digest === digest(key.token)).toBe(true);
      expect(JSON.stringify(row).includes(key.token)).toBe(false);
      expect((await http("/api-keys", "GET", undefined, key)).status).toBe(403);
      expect(
        (await http("/emails", "POST", { ...send, from: `a@${otherSender.name}` }, key)).status,
      ).toBe(403);
      expect((await http("/emails", "POST", input, key, true)).status).toBe(202);
      const read = async () => {
        const result = await (await http(path)).json();
        expect(Object.hasOwn(result, "token") || Object.hasOwn(result, "digest")).toBe(false);
        return apiKey.parse(result);
      };
      const last = (await read()).lastUsedAt;
      expect(last).not.toBeNull();
      await database().findKey(digest(key.token));
      expect((await read()).lastUsedAt).toBe(last);
      const renamed = await http(path, "PATCH", { name: "New" }, admin, true);
      expect(apiKey.parse(await renamed.json()).name).toBe("New");
      const list = await (await http("/api-keys?limit=2")).json();
      expect(keyPage.parse(list).data).toHaveLength(2);
      expect(JSON.stringify(list)).not.toMatch(/"(digest|token)":/);
      const rotated = await http(`${path}/rotate`, "POST", undefined, admin, true);
      expect(rotated.headers.get("cache-control")).toBe("no-store");
      const fresh = issuedKey.parse(await rotated.json());
      expect(fresh.token === key.token).toBe(false);
      expect(fresh.domainId).toBe(d.id);
      expect((await http("/emails", "POST", input, key)).status).toBe(401);
      expect((await http("/emails", "POST", input, fresh)).status).toBe(202);
      expect((await http(path, "DELETE")).status).toBe(204);
      expect((await http("/emails", "POST", input, fresh, true)).status).toBe(401);
      expect((await http(`${path}/rotate`, "POST")).status).toBe(409);
      expect((await read()).revokedAt).not.toBeNull();
    });

    it("invalidates queued mail across disable/enable and re-registration; preserves replay, ambiguity and history", async () => {
      compose("stop", "worker");
      try {
        const d = await verified("queue.test");
        const { domains, apiKeys, emails } = service();
        const key = await apiKeys.create({ ...sending, domainId: d.id }, admin);
        const msg = { ...send, from: "notice@queue.test", subject: "Never hand off" };
        const ctx = { token: key.token, key: "disable" };
        const queued = await emails.send(msg, ctx);
        const stale = await emails.send(msg, key);
        const { pool } = stack();
        const recipient = (
          await pool.query("SELECT id FROM sendock.recipients WHERE email_id=$1", [stale.id])
        ).rows[0].id;
        expect(await database().claim(recipient)).not.toBeNull();
        await domains.update(d.id, { state: "disabled" }, admin);
        expect(await emails.send(msg, ctx)).toEqual(queued);
        await expect(emails.send(msg, key)).rejects.toMatchObject({ code: "forbidden" });
        await domains.update(d.id, { state: "enabled" }, admin);
        const queuedRecipient = (
          await pool.query("SELECT id FROM sendock.recipients WHERE email_id=$1", [queued.id])
        ).rows[0].id;
        expect(await database().claim(queuedRecipient)).toBeNull();
        expect((await emails.get(queued.id, admin)).status).toBe("failed");
        const deleted = await emails.send(msg, key);
        await domains.delete(d.id, admin);
        const replacement = await verified("queue.test");
        expect(replacement.id).not.toBe(d.id);
        await expect(emails.send(msg, key)).rejects.toMatchObject({ code: "forbidden" });
        await pool.query(
          "UPDATE sendock.outbox SET run_at=now(),relay_at=now() WHERE recipient_id=$1",
          [recipient],
        );
        compose("start", "worker");
        for (const item of [queued, deleted, stale]) {
          await expect
            .poll(async () => (await emails.get(item.id, admin)).status, { timeout: 20000 })
            .toBe(item === stale ? "unknown" : "failed");
        }
        expect((await emails.get(queued.id, admin)).recipients[0]?.attempts).toBe(0);
        const inbox = await (await fetch(`${stack().mailpit}/messages`)).json();
        expect(inbox.messages.some((m: { Subject: string }) => m.Subject === msg.subject)).toBe(
          false,
        );
      } finally {
        compose("start", "worker");
      }
    }, 90000);
  });
}
