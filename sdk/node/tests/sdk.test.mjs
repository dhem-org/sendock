import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Sendock, SendockError, verifyWebhook } from "sendock";

const load = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const client = new Sendock({ baseUrl: "https://mock.test/prefix/v1/", apiKey: "test" });
const body = { from: "a@example.test", to: "b@example.test", subject: "Test", text: "Test" };
const original = globalThis.fetch;
async function mock(fetch, run) {
  globalThis.fetch = fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
}

test("every public operation uses the specified verb, path, query and body", async () => {
  const spec = load("../../../docs/openapi.json");
  for (const [path, methods] of Object.entries(spec.paths))
    for (const [verb, op] of Object.entries(methods)) {
      const args = path.includes("{id}") ? ["a/b"] : [];
      if (op.requestBody) args.push(body);
      const query = Object.fromEntries(
        op.parameters
          .filter((p) => p.in === "query")
          .map((p) => [p.name, p.schema.type === "integer" ? 5 : "a+b"]),
      );
      args.push(query);
      const status = Number(Object.keys(op.responses).find((s) => s.startsWith("2")));
      let request;
      await mock(
        async (url, init) => {
          request = { url, init };
          return new Response(status === 204 ? null : "{}", { status });
        },
        async () => {
          assert.deepEqual(await client[op.operationId](...args), status === 204 ? undefined : {});
        },
      );
      assert.equal(request.url.pathname, `/prefix/v1${path.replace("{id}", "a%2Fb")}`);
      assert.equal(request.url.searchParams.toString(), new URLSearchParams(query).toString());
      assert.equal(request.init.method, verb.toUpperCase());
      assert.equal(request.init.headers.Authorization, "Bearer test");
      assert.equal(request.init.redirect, "manual");
      assert.equal(request.init.body, op.requestBody ? JSON.stringify(body) : null);
    }
});

test("retries only safe requests, preserving bytes and respecting retry-after", async () => {
  let calls = 0;
  await mock(
    async () => {
      calls++;
      throw new TypeError("lost");
    },
    async () => {
      await assert.rejects(client.sendEmail(body), { code: "network_error" });
      await assert.rejects(
        client.marketingChange({
          action: "upsert",
          contacts: [{ email: body.to, properties: { score: 1, active: false } }],
        }),
        { code: "network_error" },
      );
      await assert.rejects(client.rotateApiKey("id"), { code: "network_error" });
      await assert.rejects(client.sendEmail(body, { idempotencyKey: " " }), TypeError);
    },
  );
  assert.equal(calls, 3);
  const seen = [];
  const start = Date.now();
  await mock(
    async (_, init) => {
      seen.push([init.body, init.headers["Idempotency-Key"]]);
      return seen.length === 1
        ? new Response("", { status: 429, headers: { "Retry-After": "1" } })
        : Response.json({ id: "ok" });
    },
    async () => assert.equal((await client.sendEmail(body, { idempotencyKey: "stable" })).id, "ok"),
  );
  assert.ok(Date.now() - start >= 950);
  assert.deepEqual(seen, Array(2).fill([JSON.stringify(body), "stable"]));
  await mock(
    async () =>
      Response.json(
        { error: { code: "quota_exceeded" } },
        { status: 429, headers: { "Retry-After": "90" } },
      ),
    async () => {
      await assert.rejects(
        client.listApiKeys(),
        (e) =>
          e instanceof SendockError &&
          e.status === 429 &&
          e.code === "quota_exceeded" &&
          e.retryAfter === 90,
      );
    },
  );
});

test("abort during retry and timeout during send", async () => {
  const controller = new AbortController();
  let calls = 0;
  await mock(
    async () => {
      calls++;
      setTimeout(() => controller.abort(), 10);
      return new Response("", { status: 503 });
    },
    async () => {
      await assert.rejects(client.getEmail("id", { signal: controller.signal }), {
        name: "AbortError",
      });
    },
  );
  assert.equal(calls, 1);
  await mock(
    async (_, init) =>
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error("did not abort")), 500);
        init.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal.reason);
        });
      }),
    async () => assert.rejects(client.sendEmail(body, { timeoutMs: 10 }), { code: "timeout" }),
  );
});

test("shared signature, rotation, exact bytes, timestamp and signed ID", () => {
  const { body, headers, secret, mismatched } = load("../../webhook.json");
  const now = Date.now;
  const at = (delta) => {
    Date.now = () => 1000 * (Number(headers["webhook-timestamp"]) + delta);
  };
  try {
    at(300);
    assert.equal(
      verifyWebhook(Buffer.from(body), new Headers(headers), secret).id,
      headers["webhook-id"],
    );
    for (const [raw, h, s] of [
      [body.trim(), headers, secret],
      [body, {}, secret],
      [body, headers, "whsec_"],
      [
        body,
        { ...headers, "webhook-signature": headers["webhook-signature"].replaceAll("v1", "v2") },
        secret,
      ],
      [
        body.replace(headers["webhook-id"], "different"),
        { ...headers, "webhook-signature": mismatched },
        secret,
      ],
    ])
      assert.throws(() => verifyWebhook(raw, h, s), { code: "invalid_webhook" });
    for (const delta of [-301, 301]) {
      at(delta);
      assert.throws(() => verifyWebhook(body, headers, secret), { code: "invalid_webhook" });
    }
  } finally {
    Date.now = now;
  }
});
