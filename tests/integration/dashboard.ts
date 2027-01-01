import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  dashboardSession,
  domain,
  domainPage,
  emailPage,
  issuedKey,
  keyPage,
  team,
} from "@sendock/contracts";
import { createSendock, digest, SendockError } from "@sendock/core";
import { dashboardAdapter, type Identity, teams } from "@sendock/dashboard-api";
import { migrateDatabase, postgresDatabase } from "@sendock/database";
import express from "express";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootstrap } from "./bootstrap.js";
import type { start } from "./compose.js";

type Stack = Awaited<ReturnType<typeof start>>;
const uiOrigin = "http://localhost:4173";
const acceptance = "/invitations/accept";
const orgPath = (id: string) => `/organizations/${id}`;

async function ownerCommand(connectionString: string, path: string, email: string, org?: string) {
  const args = ["apps/runtime/dist/owner.js", path, email, ...(org ? [org] : [])];
  const child = spawn(process.execPath, args, {
    env: { ...process.env, DATABASE_URL: connectionString },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10000,
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      output += chunk;
    });
  }
  const [code] = await once(child, "close");
  expect(/[a-zA-Z0-9_-]{43}/.test(output)).toBe(false);
  return code;
}

export function dashboardTests(get: () => Stack) {
  describe("embedded dashboard identity and organization management", () => {
    const app = express();
    const server = createServer(app);
    const identities = new Map<string, Identity>();
    const letters = new Map<string, string[]>();
    const records = new Map<string, string[]>();
    let base: string;
    let service: ReturnType<typeof teams>;

    function person(name: string, other?: Partial<Identity>) {
      const subject = randomUUID();
      const identity = {
        issuer: "urn:sendock:test:embedded",
        subject,
        email: `${subject}@example.test`,
        name,
        fresh: true,
        ...other,
      };
      const proof = randomBytes(32).toString("base64url");
      identities.set(proof, identity);
      return { identity, proof };
    }

    function http(
      proof: string,
      path: string,
      method = "GET",
      body?: unknown,
      headers: Record<string, string> = {},
      prefix = "/dashboard",
    ) {
      return fetch(base + prefix + path, {
        method,
        headers: {
          "X-Test-Host-Proof": proof,
          "X-Sendock-Dashboard": "1",
          Origin: uiOrigin,
          "Content-Type": "application/json",
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(5000),
      });
    }
    async function session(proof: string) {
      const result = await http(proof, "/session");
      expect(result.status).toBe(200);
      expect(result.headers.get("cache-control")).toBe("no-store");
      return dashboardSession.parse(await result.json());
    }
    async function create(proof: string, name: string) {
      const result = await http(proof, "/organizations", "POST", { name });
      expect(result.status).toBe(201);
      return ((await result.json()) as { id: string }).id;
    }
    function accept(proof: string, token: string) {
      return http(proof, acceptance, "POST", { token });
    }
    function invite(proof: string, org: string, email: string, role: string) {
      return http(proof, `${orgPath(org)}/invitations`, "POST", { email, role });
    }
    function lastToken(email: string) {
      const token = letters.get(email)?.at(-1);
      if (!token) throw new Error("Expected a captured invitation email");
      return token;
    }

    beforeAll(async () => {
      const { pool } = get();
      service = teams(pool, true);
      for (const [prefix, allowCreate] of [
        ["/dashboard", true],
        ["/closed", false],
      ] as const) {
        app.use(
          prefix,
          dashboardAdapter({
            uiOrigin,
            authenticate: async (req) => identities.get(req.get("X-Test-Host-Proof") ?? "") ?? null,
            teams: allowCreate ? service : teams(pool, false),
            ...(!allowCreate && {
              hostedBilling: async ({ method, user, organizationId }) => ({
                method,
                userId: user.id,
                organizationId,
              }),
            }),
            mail: async (email, _subject, text) => {
              const token = /\/join#([a-zA-Z0-9_-]{43})(?=\s|$)/.exec(text)?.[1];
              if (!token) throw new Error("Expected a raw invitation fragment");
              letters.set(email, [...(letters.get(email) ?? []), token]);
            },
            provider: { kind: "smtp", mailpit: true },
            http: {
              database: postgresDatabase(pool),
              webhooks: {
                encryptionKey: randomBytes(32).toString("base64"),
                localOrigin: "http://127.0.0.1:9080",
              },
              resolver: async (name) => records.get(name) ?? [],
            },
          }),
        );
      }
      const started = once(server, "listening");
      server.listen(0, "127.0.0.1");
      await started;
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing dashboard address");
      base = `http://127.0.0.1:${address.port}`;
    });
    afterAll(async () => {
      if (!server.listening) return;
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    });

    it("restricts hosted billing to the current owner and rolls back failed provisioning", async () => {
      const { pool } = get();
      const owner = person("Host owner");
      const member = person("Host admin");
      const { user } = await session(owner.proof);
      const restricted = teams(pool, true, {
        async created(db, id, userId) {
          const { rows } = await db.query(
            "SELECT role FROM sendock.memberships WHERE organization_id=$1 AND user_id=$2",
            [id, userId],
          );
          expect(rows[0]?.role).toBe("owner");
          throw new SendockError("forbidden");
        },
        async member() {
          throw new SendockError("forbidden");
        },
      });
      await expect(restricted.create(user.id, "Rejected")).rejects.toMatchObject({
        code: "forbidden",
      });
      expect(await restricted.list(user.id)).toHaveLength(0);
      const org = await create(owner.proof, "Owner only");
      const path = `${orgPath(org)}/billing`;
      expect((await http(owner.proof, path)).status).toBe(404);
      const billing = (proof: string, method = "GET") =>
        http(
          proof,
          path,
          method,
          method === "POST" ? { organizationId: randomUUID() } : undefined,
          {},
          "/closed",
        );
      expect((await billing(member.proof)).status).toBe(404);
      expect((await billing("")).status).toBe(401);
      for (const method of ["GET", "POST"]) {
        const response = await billing(owner.proof, method);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual({ method, userId: user.id, organizationId: org });
      }
      expect((await invite(owner.proof, org, member.identity.email, "admin")).status).toBe(204);
      const token = lastToken(member.identity.email);
      const admin = await session(member.proof);
      await expect(restricted.accept(admin.user, token)).rejects.toMatchObject({
        code: "forbidden",
      });
      expect((await accept(member.proof, token)).status).toBe(200);
      expect((await billing(member.proof, "POST")).status).toBe(403);
      await service.transfer(user.id, org, admin.user.id, true);
      expect((await billing(owner.proof)).status).toBe(403);
      expect((await billing(member.proof)).status).toBe(200);
    });
    it("isolates host identities, organization selection, and independent developer keys", async () => {
      const owner = person("Owner");
      const developer = person("Developer");
      const sameAddress = person("Other provider", {
        issuer: "urn:sendock:test:other-provider",
        subject: developer.identity.subject,
        email: developer.identity.email,
      });
      expect((await http("", "/session")).status).toBe(401);
      expect(
        (
          await http(
            owner.proof,
            "/organizations",
            "POST",
            { name: "Denied" },
            { Origin: "https://untrusted.example.test" },
          )
        ).status,
      ).toBe(403);
      expect(
        (await http(owner.proof, "/session", "GET", undefined, { "X-Sendock-Dashboard": "0" }))
          .status,
      ).toBe(403);
      const org = await create(owner.proof, "Dashboard sending");
      expect(
        (await http(owner.proof, "/organizations", "POST", { name: "Denied" }, {}, "/closed"))
          .status,
      ).toBe(403);
      const otherOrg = await create(developer.proof, "Developer's team");
      expect((await http(developer.proof, `${orgPath(org)}/members`)).status).toBe(404);
      expect((await invite(owner.proof, org, developer.identity.email, "developer")).status).toBe(
        204,
      );
      expect((await accept(developer.proof, lastToken(developer.identity.email))).status).toBe(200);
      expect((await invite(owner.proof, org, developer.identity.email, "viewer")).status).toBe(409);
      const developerSession = await session(developer.proof);
      expect(developerSession.organizations.map(({ id, role }) => ({ id, role }))).toEqual(
        expect.arrayContaining([
          { id: org, role: "developer" },
          { id: otherOrg, role: "owner" },
        ]),
      );
      const foreignSession = await session(sameAddress.proof);
      expect(foreignSession.user.id).not.toBe(developerSession.user.id);
      expect(foreignSession.organizations).toEqual([]);
      const registered = await http(developer.proof, `${orgPath(org)}/domains`, "POST", {
        name: `${randomUUID()}.test`,
      });
      expect(registered.status).toBe(201);
      const sender = domain.parse(await registered.json());
      records.set(sender.challenge.name, [sender.challenge.expected]);
      expect(
        (await http(developer.proof, `${orgPath(org)}/domains/${sender.id}/verify`, "POST")).status,
      ).toBe(200);
      expect(
        domainPage.parse(await (await http(developer.proof, `${orgPath(otherOrg)}/domains`)).json())
          .data,
      ).toEqual([]);
      expect(
        (await http(developer.proof, `${orgPath(otherOrg)}/domains/${sender.id}`)).status,
      ).toBe(404);
      const keys = `${orgPath(org)}/api-keys`;
      const credential = { name: "Site mailer", permissions: ["emails:send"], domainId: sender.id };
      expect(
        (
          await http(developer.proof, keys, "POST", {
            name: credential.name,
            permissions: credential.permissions,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await http(developer.proof, keys, "POST", {
            ...credential,
            permissions: ["emails:send", "keys:manage"],
          })
        ).status,
      ).toBe(400);
      expect(
        (await http(developer.proof, `${orgPath(otherOrg)}/api-keys`, "POST", credential)).status,
      ).toBe(404);
      const adminKey = issuedKey.parse(
        await (
          await http(owner.proof, keys, "POST", { name: "History", permissions: ["emails:read"] })
        ).json(),
      );
      const managed = `${keys}/${adminKey.id}`;
      expect((await http(developer.proof, `${managed}/rotate`, "POST")).status).toBe(403);
      expect(
        (await http(developer.proof, `${orgPath(otherOrg)}/api-keys/${adminKey.id}`, "DELETE"))
          .status,
      ).toBe(404);
      expect((await http(owner.proof, managed, "PATCH", { name: "Audit" })).status).toBe(200);
      const expiresAt = new Date(Date.now() + 3600000).toISOString();
      expect((await http(owner.proof, `${managed}/expire`, "POST", { expiresAt })).status).toBe(
        200,
      );
      expect((await http(owner.proof, `${managed}/expire`, "POST", { expiresAt })).status).toBe(
        400,
      );
      const rotated = issuedKey.parse(
        await (await http(owner.proof, `${managed}/rotate`, "POST")).json(),
      );
      expect(rotated).toMatchObject({ name: "Audit", expiresAt });
      const lookup = postgresDatabase(get().pool).findKey;
      expect(await lookup(digest(adminKey.token))).toBeNull();
      expect(await lookup(digest(rotated.token))).not.toBeNull();
      expect((await http(owner.proof, managed, "DELETE")).status).toBe(204);
      expect(await lookup(digest(rotated.token))).toBeNull();
      const issued = await http(developer.proof, keys, "POST", credential);
      expect(issued.status).toBe(201);
      const { id, token } = issuedKey.parse(await issued.json());
      expect(
        (await http("", "/session", "GET", undefined, { Authorization: `Bearer ${token}` })).status,
      ).toBe(401);
      expect(
        (await http(developer.proof, `${orgPath(org)}/progress`, "POST", { dismissed: true }))
          .status,
      ).toBe(204);
      expect(
        (await session(developer.proof)).organizations.map(({ id, dismissed }) => ({
          id,
          dismissed,
        })),
      ).toEqual(
        expect.arrayContaining([
          { id: org, dismissed: true },
          { id: otherOrg, dismissed: false },
        ]),
      );
      expect(
        keyPage.parse(await (await http(developer.proof, `${orgPath(otherOrg)}/api-keys`)).json())
          .data,
      ).toEqual([]);
      expect(
        (await http(owner.proof, `${orgPath(org)}/members/${developerSession.user.id}`, "DELETE"))
          .status,
      ).toBe(204);
      expect((await http(developer.proof, keys)).status).toBe(401);
      expect((await session(developer.proof)).organizations.map((item) => item.id)).toEqual([
        otherOrg,
      ]);
      const database = postgresDatabase(get().pool);
      expect(await database.findKey(digest(token))).toMatchObject({
        keyId: id,
        organizationId: org,
        permissions: ["emails:send"],
        domainId: sender.id,
      });
      const developerApi = createSendock({ database });
      const message = {
        from: `hello@${sender.name}`,
        to: "reader@example.test",
        subject: "Independent credential",
        text: "Mailpit only.",
      };
      await expect(
        developerApi.emails.send({ ...message, from: "hello@sendock.test" }, { token }),
      ).rejects.toMatchObject({ code: "forbidden" });
      const mail = await developerApi.emails.send(message, { token });
      expect(await database.get(org, mail.id)).not.toBeNull();
      expect(await database.get(otherOrg, mail.id)).toBeNull();
      const list = `${orgPath(org)}/emails`;
      const history = await (
        await http(owner.proof, `${list}?q=READER&sort=asc&start=2020-01-01&end=2099-12-31`)
      ).json();
      expect(emailPage.parse(history).data).toMatchObject([{ id: mail.id, recipientCount: 1 }]);
      expect(JSON.stringify(history)).not.toContain(message.text);
      // Suppressed submissions are real intake, without starting 21 extra deliveries.
      const blocked = "blocked@example.test";
      await database.history.add(org, blocked);
      for (let i = 0; i < 21; i++)
        await developerApi.emails.send(
          { ...message, to: blocked, subject: `Receipt ${i}` },
          { token },
        );
      const usagePath = `${orgPath(org)}/usage`;
      expect((await http(developer.proof, usagePath)).status).toBe(401);
      expect((await http(developer.proof, `${usagePath}/summary`)).status).toBe(401);
      expect((await http(owner.proof, `${usagePath}?days=91`)).status).toBe(400);
      const daily = await (await http(owner.proof, `${usagePath}?days=7`)).json();
      expect(daily.data).toHaveLength(7);
      expect(daily.data[0]).toMatchObject({ accepted: 22, suppressed: 21, delivered: 0 });
      expect(await (await http(owner.proof, `${usagePath}/summary`)).json()).toMatchObject({
        today: { accepted: 22, suppressed: 21 },
      });
      const recent = emailPage.parse(await (await http(owner.proof, list)).json());
      expect(recent.hasMore).toBe(true);
      expect(recent.data).toHaveLength(20);
      const receipts = async (query: string) =>
        emailPage.parse(
          await (await http(owner.proof, `${list}?status=suppressed&${query}`)).json(),
        );
      const first = await receipts("sort=asc");
      expect(first.hasMore).toBe(true);
      expect(first.data).toHaveLength(20);
      const last = await receipts("sort=asc&page=2");
      expect(last.hasMore).toBe(false);
      expect(last.data).toHaveLength(1);
      expect((await receipts("sort=desc")).data[0]).toEqual(last.data[0]);
      expect(new Set([...first.data, ...last.data].map((row) => row.id)).size).toBe(21);
      const mixed = await developerApi.emails.send(
        { ...message, to: [message.to, blocked], subject: "Mixed" },
        { token },
      );
      const match = emailPage.parse(await (await http(owner.proof, `${list}?q=blocked`)).json())
        .data[0];
      expect(match).toMatchObject({ id: mixed.id, recipientCount: 2, to: message.to });
      expect(["processing", "partial"]).toContain(match?.status);
      expect((await http(owner.proof, `${list}?start=2025-01-02&end=2025-01-01`)).status).toBe(400);
      expect((await http(owner.proof, `${list}?status=invalid`)).status).toBe(400);
      expect(
        await (await http(developer.proof, `${orgPath(otherOrg)}/emails?q=${mail.id}`)).json(),
      ).toEqual({ data: [], hasMore: false });
      expect((await http(developer.proof, list)).status).toBe(401);
      const path = `${orgPath(org)}/domains/${sender.id}`;
      expect((await http(owner.proof, path, "PATCH", { state: "suspended" })).status).toBe(403);
      expect((await http(owner.proof, path, "PATCH", { state: "disabled" })).status).toBe(200);
      expect((await http(owner.proof, path, "DELETE")).status).toBe(204);
      expect((await http(owner.proof, path)).status).toBe(404);
    });

    it("serializes invitations and ownership transfers while rejecting stale proofs and privilege escalation", async () => {
      const owner = person("Owner");
      const admin = person("Admin");
      const viewer = person("Viewer");
      const wrongAccount = person("Other email");
      const org = await create(owner.proof, "Dashboard invitations");
      const prefix = orgPath(org);
      const ownerId = (await session(owner.proof)).user.id;
      const started = await Promise.all([
        invite(owner.proof, org, admin.identity.email, "admin"),
        invite(owner.proof, org, admin.identity.email, "admin"),
      ]);
      expect(started.map((item) => item.status)).toEqual([204, 204]);
      const adminTokens = letters.get(admin.identity.email) ?? [];
      expect(adminTokens).toHaveLength(2);
      const registerable = await Promise.all(
        adminTokens.map((token) => service.canRegister(admin.identity.email, token)),
      );
      expect(registerable.filter(Boolean)).toHaveLength(1);
      const active = adminTokens[registerable.indexOf(true)];
      if (!active) throw new Error("Missing active invite");
      expect(await service.canRegister(admin.identity.email, active, true)).toBe(false);
      expect(await service.canRegister(wrongAccount.identity.email, active)).toBe(false);
      expect((await accept(wrongAccount.proof, active)).status).toBe(404);
      const results = await Promise.all([accept(admin.proof, active), accept(admin.proof, active)]);
      expect(results.map((item) => item.status).sort()).toEqual([200, 404]);
      expect(await service.canRegister(admin.identity.email, active)).toBe(false);
      const adminId = (await session(admin.proof)).user.id;
      expect((await invite(admin.proof, org, viewer.identity.email, "admin")).status).toBe(403);
      expect((await invite(owner.proof, org, viewer.identity.email, "owner")).status).toBe(400);
      expect((await http(admin.proof, `${prefix}/members/${ownerId}`, "DELETE")).status).toBe(403);
      expect((await http(owner.proof, `${prefix}/members/${ownerId}`, "DELETE")).status).toBe(403);
      expect(
        (await http(owner.proof, `${prefix}/members/${ownerId}`, "PATCH", { role: "admin" }))
          .status,
      ).toBe(403);
      expect((await invite(admin.proof, org, viewer.identity.email, "viewer")).status).toBe(204);
      const viewerToken = lastToken(viewer.identity.email);
      expect((await accept(viewer.proof, viewerToken)).status).toBe(200);
      const viewerId = (await session(viewer.proof)).user.id;
      expect((await http(viewer.proof, `${prefix}/api-keys`)).status).toBe(403);
      expect((await invite(viewer.proof, org, wrongAccount.identity.email, "viewer")).status).toBe(
        403,
      );
      expect(
        (await http(admin.proof, `${prefix}/members/${viewerId}`, "PATCH", { role: "admin" }))
          .status,
      ).toBe(403);
      expect((await invite(owner.proof, org, wrongAccount.identity.email, "admin")).status).toBe(
        204,
      );
      const stale = lastToken(wrongAccount.identity.email);
      expect(await service.canRegister(wrongAccount.identity.email, stale)).toBe(true);
      const transfer = (proof: string, target: string) =>
        http(proof, `${prefix}/members/${target}/transfer`, "POST");
      expect((await transfer(owner.proof, ownerId.toUpperCase())).status).toBe(400);
      expect(
        (await transfer(owner.proof, (await session(wrongAccount.proof)).user.id)).status,
      ).toBe(404);
      owner.identity.fresh = false;
      expect((await transfer(owner.proof, adminId)).status).toBe(403);
      owner.identity.fresh = true;
      const transfers = await Promise.all([
        transfer(owner.proof, adminId),
        transfer(owner.proof, adminId),
      ]);
      expect(transfers.map((item) => item.status).sort()).toEqual([204, 403]);
      const response = await http(admin.proof, `${prefix}/members`);
      expect(response.status).toBe(200);
      const roster = team.parse(await response.json());
      expect(roster.members.filter((item) => item.role === "owner").map((item) => item.id)).toEqual(
        [adminId],
      );
      expect(roster.members.find((item) => item.id === ownerId)?.role).toBe("admin");
      expect(roster.invitations).toEqual([]);
      expect(await service.canRegister(wrongAccount.identity.email, stale)).toBe(false);
      expect((await accept(wrongAccount.proof, stale)).status).toBe(404);
      expect((await http(owner.proof, `${prefix}/members/${adminId}`, "DELETE")).status).toBe(403);
    });

    it("protects suppression history and webhook diagnostics and replay", async () => {
      const owner = person("Operations");
      const viewer = person("Observer");
      const org = await create(owner.proof, "Operations");
      const prefix = orgPath(org);
      expect((await invite(owner.proof, org, viewer.identity.email, "viewer")).status).toBe(204);
      expect((await accept(viewer.proof, lastToken(viewer.identity.email))).status).toBe(200);
      expect((await http(viewer.proof, `${prefix}/usage`)).status).toBe(200);
      const blocks = `${prefix}/suppressions`;
      const address = "Person+Tag@example.test";
      expect((await http(viewer.proof, blocks)).status).toBe(403);
      const block = await (await http(owner.proof, blocks, "POST", { address })).json();
      expect((await http(viewer.proof, `${blocks}/${block.id}`, "DELETE")).status).toBe(403);
      expect((await http(owner.proof, `${blocks}/${block.id}`, "DELETE")).status).toBe(204);
      await http(owner.proof, blocks, "POST", { address });
      await http(owner.proof, blocks, "POST", { address: "another@example.test" });
      const filtered = `${blocks}?address=${encodeURIComponent(address)}`;
      expect(await (await http(owner.proof, `${filtered}&reason=complaint`)).json()).toMatchObject({
        data: [],
      });
      const firstPage = await (await http(owner.proof, `${filtered}&reason=manual&limit=1`)).json();
      expect(firstPage.nextCursor).toBeTruthy();
      const secondPage = await (
        await http(owner.proof, `${filtered}&after=${firstPage.nextCursor}`)
      ).json();
      expect(secondPage.data).toHaveLength(1);
      expect([...firstPage.data, ...secondPage.data]).toContainEqual(
        expect.objectContaining({ id: block.id, removedAt: expect.any(String) }),
      );
      const hooks = `${prefix}/webhooks`;
      const input = { url: "http://127.0.0.1:9080/events", events: ["email.accepted"] };
      expect((await http(viewer.proof, hooks, "POST", input)).status).toBe(403);
      const created = await http(owner.proof, hooks, "POST", input);
      expect(created.status).toBe(201);
      const hook = `${hooks}/${(await created.json()).id}`;
      expect(await (await http(owner.proof, hooks)).text()).not.toContain("secret");
      expect((await http(owner.proof, hook, "PATCH", { events: ["email.failed"] })).status).toBe(
        200,
      );
      expect((await http(owner.proof, `${hook}/rotate`, "POST")).status).toBe(200);
      const testJob = await (await http(owner.proof, `${hook}/test`, "POST")).json();
      const job = `${prefix}/webhook-deliveries/${testJob.id}`;
      expect((await http(viewer.proof, `${job}/payload`)).status).toBe(403);
      expect(await (await http(owner.proof, `${job}/payload`)).json()).toMatchObject({
        type: "webhook.test",
        id: testJob.eventId,
      });
      expect((await http(owner.proof, `${job}/attempts`)).status).toBe(200);
      expect((await http(owner.proof, `${job}/replay`, "POST")).status).toBe(409);
      // Local terminal HTTP fixture: no network traffic or live webhook worker.
      await get().pool.query(
        "UPDATE sendock.webhook_deliveries SET status='failed', terminal_at=now(), attempts=1,cycle_attempts=1,run_at=NULL,relay_at=NULL WHERE id=$1",
        [testJob.id],
      );
      await get().pool.query(
        "INSERT INTO sendock.webhook_attempts(delivery_id,attempt,finished_at,http_status,error) VALUES($1,1,now(),503,'http')",
        [testJob.id],
      );
      expect(await (await http(owner.proof, `${job}/attempts`)).json()).toMatchObject({
        data: [{ attempt: 1, httpStatus: 503, error: "http" }],
      });
      expect((await http(viewer.proof, `${job}/replay`, "POST")).status).toBe(403);
      expect(await (await http(owner.proof, `${job}/replay`, "POST")).json()).toMatchObject({
        eventId: testJob.eventId,
        replays: 1,
        status: "pending",
      });
      expect((await http(owner.proof, hook, "DELETE")).status).toBe(204);
    });

    it("shares the invitation budget across organizations for the same user", async () => {
      const personA = person("Inviter");
      const first = await create(personA.proof, "First team");
      const second = await create(personA.proof, "Second team");
      const user = (await session(personA.proof)).user;
      await get().pool.query(
        `INSERT INTO sendock.invitations(organization_id,email,role,token_digest,invited_by,expires_at,closed_at)
         SELECT $1,'fixture@example.test','viewer',encode(sha256(gen_random_uuid()::text::bytea),'hex'),$2,now(),now() FROM generate_series(1,49)`,
        [first, user.id],
      );
      const result = await Promise.all(
        [first, second].map((org) => invite(personA.proof, org, "member@example.test", "viewer")),
      );
      expect(result.map((r) => r.status).sort()).toEqual([204, 429]);
    });

    it("provisions first owners by private CLI on fresh and existing installations without changing keys", async () => {
      const stack = get();
      const dbName = `dashboard_${randomBytes(8).toString("hex")}`;
      const url = new URL(stack.connectionString);
      url.pathname = `/${dbName}`;
      const artifacts = "/tmp/pi-temp-stuff";
      await mkdir(artifacts, { recursive: true });
      const dir = await mkdtemp(join(artifacts, "sendock-owner-"));
      const pool = new Pool({ connectionString: url.href });
      let created = false;
      try {
        await stack.pool.query(`CREATE DATABASE ${dbName}`);
        created = true;
        await migrateDatabase(pool);
        const teamService = teams(pool, false);
        const initialize = async (name: string, org?: string) => {
          const { identity } = person(name);
          const path = join(dir, name);
          expect(await ownerCommand(url.href, path, identity.email, org)).toBe(0);
          expect((await stat(path)).mode & 0o777).toBe(0o600);
          const token = (await readFile(path, "utf8")).trim();
          expect(await teamService.canRegister(identity.email, token, true)).toBe(true);
          const user = await teamService.user(identity);
          await expect(
            teamService.accept({ ...user, email: "different@example.test" }, token),
          ).rejects.toMatchObject({ code: "not_found" });
          const accepted = await teamService.accept(user, token);
          expect(await teamService.grant(user.id, accepted.id)).toMatchObject({ role: "owner" });
          await expect(teamService.accept(user, token)).rejects.toMatchObject({
            code: "not_found",
          });
          expect(await teamService.canRegister(identity.email, token, true)).toBe(false);
          expect(
            await ownerCommand(url.href, join(dir, `${name}-retry`), identity.email, accepted.id),
          ).toBe(1);
          return accepted.id;
        };
        await initialize("first");
        expect((await pool.query("SELECT 1 FROM sendock.api_keys")).rowCount).toBe(0);
        expect(await ownerCommand(url.href, join(dir, "implicit"), "second@example.test")).toBe(1);
        const legacy = randomUUID();
        await pool.query(
          "INSERT INTO sendock.organizations (id,name) VALUES ($1,'Existing installation')",
          [legacy],
        );
        const existing = await bootstrap(url.href, legacy);
        const database = postgresDatabase(pool);
        const before = await database.findKey(digest(existing.token));
        expect(before?.organizationId).toBe(legacy);
        expect(await initialize("legacy", legacy)).toBe(legacy);
        expect(await database.findKey(digest(existing.token))).toEqual(before);
        expect((await pool.query("SELECT 1 FROM sendock.api_keys")).rowCount).toBe(1);
      } finally {
        try {
          await pool.end();
          if (created) await stack.pool.query(`DROP DATABASE ${dbName}`);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }
    }, 30000);
  });
}
