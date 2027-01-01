import { Resolver } from "node:dns/promises";
import { createSendock, dashboardAuth, type Database, type Grant } from "@sendock/core";
import { pageQuery, type Domain } from "@sendock/contracts";
import { expect, it, vi } from "vitest";

const organizationId = crypto.randomUUID();
const ctx = { token: "session" };
const grant: Grant = {
  organizationId,
  permissions: ["domains:manage", "keys:manage", "emails:send"],
};
const domain: Domain = {
  id: crypto.randomUUID(),
  name: "mail.example.test",
  state: "enabled",
  ownership: "pending",
  challenge: { type: "TXT", name: "_sendock.mail.example.test", expected: "proof" },
  createdAt: new Date().toISOString(),
  verifiedAt: null,
  providerReady: null,
};

function fixture() {
  const database: Database = {
    history: {
      emails: vi.fn(),
      add: vi.fn(),
      list: vi.fn(),
      remove: vi.fn(),
      events: vi.fn(),
      ingest: vi.fn(),
    },
    findKey: vi.fn(),
    accept: vi.fn(),
    get: vi.fn(),
    reserveBatch: vi.fn(),
    claim: vi.fn(),
    finish: vi.fn(),
    domains: {
      register: vi.fn(),
      list: vi.fn(),
      get: async () => ({ domain, revision: 3 }),
      change: vi.fn(),
      verify: vi.fn(async () => domain),
    },
    keys: {
      create: vi.fn(),
      list: vi.fn(),
      get: vi.fn(),
      rename: vi.fn(),
      rotate: vi.fn(),
      expire: vi.fn(),
      revoke: vi.fn(),
    },
  };
  const auth = async () => grant;
  return { database, auth };
}

it("normalizes IDNs and creates a new unpredictable challenge per registration", async () => {
  const options = fixture();
  const { domains } = createSendock(options);
  await domains.register({ name: " BÜCHER.Example.TEST. " }, ctx);
  await domains.register({ name: "xn--bcher-kva.example.test" }, ctx);
  const calls = vi.mocked(options.database.domains.register).mock.calls;
  for (const [org, name, challenge] of calls) {
    expect([org, name]).toEqual([organizationId, "xn--bcher-kva.example.test"]);
    expect(challenge).toMatch(/^sendock-verification=[a-f0-9]{64}$/);
  }
  expect(calls[0]?.[2]).not.toEqual(calls[1]?.[2]);
});
it.each([
  "localhost",
  "*.test",
  "a:b.test",
  "https://host.test",
  "user@host.test",
  "a..test",
  "a.test..",
  "a-.test",
  "-a.test",
  "127.0.0.1",
  "a.test/ok",
  "a.test%2fb.test",
  "a.test#b",
  "a\tb.test",
  "a_b.test",
  `${"a".repeat(64)}.test`,
  `${(`${"a".repeat(60)}.`).repeat(4)}test`,
])("rejects invalid sender domain %#", async (name) => {
  await expect(createSendock(fixture()).domains.register({ name }, ctx)).rejects.toMatchObject({
    code: "invalid_request",
  });
});

it.each([
  ["ENODATA", "missing"],
  ["ENOTFOUND", "missing"],
  ["ESERVFAIL", "temporary_failure"],
  ["ETIMEOUT", "temporary_failure"],
])("handles DNS %s without exposing resolver exceptions", async (code, status) => {
  const { domains } = createSendock({
    ...fixture(),
    resolver: async () => {
      throw Object.assign(new Error("private details"), { code });
    },
  });
  const result = await domains.verify(domain.id, ctx);
  expect(result.ownership).toMatchObject({ ...domain.challenge, actual: [], status });
  expect(JSON.stringify(result)).not.toContain("private details");
});
it("joins TXT chunks within records, not across records", async () => {
  const lookup = vi
    .spyOn(Resolver.prototype, "resolveTxt")
    .mockResolvedValueOnce([["pro"], ["of"]])
    .mockResolvedValueOnce([["pro", "of"]]);
  try {
    const { domains } = createSendock(fixture());
    expect((await domains.verify(domain.id, ctx)).ownership.status).toBe("incorrect");
    expect((await domains.verify(domain.id, ctx)).ownership.status).toBe("match");
    expect(lookup).toHaveBeenCalledWith(domain.challenge.name);
  } finally {
    lookup.mockRestore();
  }
});
it("bounds hung resolver calls", async () => {
  const { domains } = createSendock({
    ...fixture(),
    resolver: () => new Promise(() => {}),
    dnsTimeoutMs: 10,
  });
  expect((await domains.verify(domain.id, ctx)).ownership.status).toBe("temporary_failure");
});
it("separates provider requirements from TXT ownership; compares whole record values", async () => {
  const options = fixture();
  const { domains } = createSendock({
    ...options,
    providerDns: (name) => [
      { type: "CNAME", name: `selector._domainkey.${name}`, expected: "dkim.example.test" },
    ],
    resolver: async (_, type) => (type === "TXT" ? ["other", "proof"] : ["wrong.example.test"]),
  });
  const result = await domains.verify(domain.id, ctx);
  expect(result.ownership).toMatchObject({
    status: "match",
    expected: "proof",
    actual: ["other", "proof"],
  });
  expect(result.provider[0]).toMatchObject({
    status: "incorrect",
    expected: "dkim.example.test",
    actual: ["wrong.example.test"],
  });
  expect(options.database.domains.verify).toHaveBeenCalledWith(
    organizationId,
    domain.id,
    3,
    "match",
    false,
    undefined,
  );
});
it("checks current dashboard membership and a deny-only policy on delegation", async () => {
  const membership = vi.fn(async (_subject: { id: string }): Promise<Grant | null> => grant);
  const auth = dashboardAuth(
    async (token) => (token === ctx.token ? { id: "user" } : null),
    membership,
  );
  const { apiKeys } = createSendock({
    ...fixture(),
    auth,
    authorize: async (_, p) => p !== "emails:send",
  });
  const input = { name: "test", permissions: ["emails:send" as const] };
  await expect(apiKeys.create(input, ctx)).rejects.toMatchObject({ code: "forbidden" });
  membership.mockResolvedValueOnce(null);
  await expect(apiKeys.create(input, ctx)).rejects.toMatchObject({ code: "unauthorized" });
  expect(membership).toHaveBeenCalledTimes(2);
});
it("rejects invalid pagination and unsafe key grants", async () => {
  for (const query of [
    { limit: "0" },
    { limit: 101 },
    { after: "invalid" },
    { organizationId },
    { limit: ["1"] },
  ]) {
    expect(pageQuery.safeParse(query).success).toBe(false);
  }
  const { apiKeys } = createSendock(fixture());
  const key = { name: "test", permissions: ["emails:send" as const] };
  for (const extra of [
    { expiresAt: "2020-01-01T00:00:00Z" },
    { permissions: [] },
    { permissions: ["emails:send" as const, "emails:send" as const] },
    { domainId: domain.id, permissions: grant.permissions },
    { organizationId },
  ]) {
    await expect(apiKeys.create({ ...key, ...extra }, ctx)).rejects.toMatchObject({
      code: "invalid_request",
    });
  }
});
