import type { LookupAddress, LookupAllOptions } from "node:dns";
import { EventEmitter, once } from "node:events";
import { createServer, type IncomingMessage, type RequestListener } from "node:http";
import type { RequestOptions } from "node:https";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { postWebhook, validateDestination } from "../../packages/core/src/webhook-transport.js";

const { lookup, httpsRequest } = vi.hoisted(() => ({
  lookup: vi.fn<(name: string, options: LookupAllOptions) => Promise<LookupAddress[]>>(),
  httpsRequest:
    vi.fn<
      (url: URL, options: RequestOptions, response: (res: IncomingMessage) => void) => unknown
    >(),
}));
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:https", () => ({ request: httpsRequest }));

beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.useRealTimers());

const publicUrl = "https://receiver.test:8443/webhook?token=secret";
const publicV4 = { address: "8.8.8.8", family: 4 };
const publicV6 = { address: "2606:4700::1111", family: 6 };
const unsafe = { status: null, error: "unsafe_destination" };

it.each([
  "not a URL",
  "https:///receiver.test/webhook",
  "http://receiver.test/webhook",
  "file:///etc/passwd",
  "https://user:secret@receiver.test/",
  "https://@receiver.test/",
  "https://receiver.test/#",
  "https://receiver.test\\@other.test/",
  "https://receiv\ter.test/",
  "https://receiver.test/\0",
  "https://receiver.test:0/",
  "https://localhost./",
  "https://service.local/",
  "https://localhost/",
  "https://0.0.0.0/",
  "https://10.1.2.3/",
  "https://100.100.100.200/",
  "https://127.1/",
  "https://2130706433/",
  "https://0x7f000001/",
  "https://168.63.129.16/",
  "https://169.254.169.254/",
  "https://172.31.0.1/",
  "https://192.0.2.1/",
  "https://192.168.1.1/",
  "https://198.18.1.1/",
  "https://224.0.0.1/",
  "https://255.255.255.255/",
  "https://[::]/",
  "https://[::1]/",
  "https://[::ffff:127.0.0.1]/",
  "https://[::ffff:8.8.8.8]/",
  "https://[64:ff9b::a00:1]/",
  "https://[2001:db8::1]/",
  "https://[2002:a00:1::1]/",
  "https://[3fff::1]/",
  "https://[fc00::1]/",
  "https://[fe80::1]/",
  "https://[ff02::1]/",
])("rejects unsafe URL %s before DNS or connection", async (url) => {
  await expect(validateDestination(url)).rejects.toMatchObject({
    code: "invalid_request",
    hint: "Use a public HTTPS webhook URL.",
  });
  await expect(postWebhook(url, "", {})).resolves.toEqual(unsafe);
  expect(lookup).not.toHaveBeenCalled();
  expect(httpsRequest).not.toHaveBeenCalled();
});

it.each([
  { case: "empty", answers: [] },
  { case: "private IPv6 and public IPv4", answers: [publicV4, { address: "::1", family: 6 }] },
  {
    case: "private IPv4 and public IPv6",
    answers: [publicV6, { address: "192.168.0.1", family: 4 }],
  },
  { case: "family mismatch", answers: [{ address: "::ffff:127.0.0.1", family: 4 }] },
])("fails closed on $case DNS answers", async ({ answers }) => {
  lookup.mockResolvedValue(answers);
  await expect(validateDestination(publicUrl)).rejects.toMatchObject({ code: "invalid_request" });
  await expect(postWebhook(publicUrl, "", {})).resolves.toEqual(unsafe);
  expect(httpsRequest).not.toHaveBeenCalled();
});

it("resolves afresh for delivery and pins one checked address without changing the TLS hostname", async () => {
  lookup.mockResolvedValueOnce([publicV4]).mockResolvedValueOnce([publicV6, publicV4]);
  httpsRequest.mockImplementation((_url, _options, onResponse) => {
    const response = Object.assign(new EventEmitter(), {
      headers: {},
      statusCode: 503,
    }) as IncomingMessage;
    return Object.assign(new EventEmitter(), {
      end: (body: string) => {
        expect(body).toBe("é");
        onResponse(response);
        response.emit("end");
      },
    });
  });

  await expect(validateDestination(publicUrl)).resolves.toBeUndefined();
  await expect(
    postWebhook(publicUrl, "é", {
      Host: "other.test",
      "Content-Length": "0",
      "Transfer-Encoding": "chunked",
      Authorization: "test-signature",
    }),
  ).resolves.toEqual({ status: 503, error: null });
  expect(lookup.mock.calls).toEqual([
    ["receiver.test", { all: true }],
    ["receiver.test", { all: true }],
  ]);
  expect(httpsRequest).toHaveBeenCalledExactlyOnceWith(
    new URL(publicUrl),
    expect.objectContaining({
      method: "POST",
      agent: false,
      rejectUnauthorized: true,
      headers: { Authorization: "test-signature", "content-length": "2" },
    }),
    expect.any(Function),
  );
  const pinnedLookup = httpsRequest.mock.calls[0]?.[1].lookup;
  expect(pinnedLookup).toEqual(expect.any(Function));
  for (const [options, expected] of [
    [{}, [null, publicV6.address, 6]],
    [{ all: true }, [null, [publicV6]]],
  ] as const) {
    const callback = vi.fn();
    pinnedLookup?.("receiver.test", options, callback);
    expect(callback).toHaveBeenCalledExactlyOnceWith(...expected);
  }
  expect(lookup).toHaveBeenCalledTimes(2);
});

it("accepts public IPv4 and IPv6 literals without DNS", async () => {
  await expect(validateDestination("https://8.8.8.8/path")).resolves.toBeUndefined();
  await expect(validateDestination("https://[2606:4700::1111]/path")).resolves.toBeUndefined();
  expect(lookup).not.toHaveBeenCalled();
});

it("rejects a DNS change to a private address between validation and delivery", async () => {
  lookup
    .mockResolvedValueOnce([publicV4])
    .mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
  await expect(validateDestination(publicUrl)).resolves.toBeUndefined();
  await expect(postWebhook(publicUrl, "", {})).resolves.toEqual(unsafe);
  expect(httpsRequest).not.toHaveBeenCalled();
});

it("rejects a mixed DNS answer on retry rather than reusing the first public address", async () => {
  lookup
    .mockResolvedValueOnce([publicV4])
    .mockResolvedValueOnce([publicV4, { address: "fd00::1", family: 6 }]);
  httpsRequest.mockImplementationOnce(() => {
    throw new Error("connection failed");
  });
  await expect(postWebhook(publicUrl, "", {})).resolves.toEqual({ status: null, error: "network" });
  await expect(postWebhook(publicUrl, "", {})).resolves.toEqual(unsafe);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(httpsRequest).toHaveBeenCalledTimes(1);
});

it("does not leak resolver errors", async () => {
  lookup.mockRejectedValue(new Error("private resolver detail"));
  await expect(validateDestination(publicUrl)).rejects.toMatchObject({
    message: "invalid_request",
    hint: "Use a public HTTPS webhook URL.",
  });
  await expect(postWebhook(publicUrl, "", {})).resolves.toEqual({ status: null, error: "network" });
  expect(httpsRequest).not.toHaveBeenCalled();
});

it("includes DNS in the deadline and never connects after a late DNS answer", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<LookupAddress[]>();
  lookup.mockReturnValue(pending.promise);
  const post = expect(postWebhook(publicUrl, "", {}, { timeoutMs: 20 })).resolves.toEqual({
    status: null,
    error: "timeout",
  });
  const validation = expect(
    validateDestination(publicUrl, { timeoutMs: 20 }),
  ).rejects.toMatchObject({
    code: "invalid_request",
  });
  await vi.advanceTimersByTimeAsync(20);
  await post;
  await validation;
  pending.resolve([publicV4]);
  await vi.advanceTimersByTimeAsync(0);
  expect(httpsRequest).not.toHaveBeenCalled();
});

async function withLocalServer(handler: RequestListener, test: (origin: string) => Promise<void>) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP fixture address");
    await test(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

it("requires explicitly spelling the configured fixture port even when it is the default", async () => {
  const localOrigin = "http://127.0.0.1:80";
  await expect(
    validateDestination(`${localOrigin}/hook`, { localOrigin }),
  ).resolves.toBeUndefined();
  await expect(validateDestination("http://127.0.0.1/hook", { localOrigin })).rejects.toMatchObject(
    {
      code: "invalid_request",
    },
  );
  expect(lookup).not.toHaveBeenCalled();
});

it("permits only the exact loopback fixture origin and never follows redirects", async () => {
  const seen = vi.fn();
  await withLocalServer(
    async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      seen(req.method, req.url, req.headers["x-signature"], Buffer.concat(chunks).toString());
      res.writeHead(307, { location: "/redirect-target" }).end();
    },
    async (localOrigin) => {
      const url = `${localOrigin}/webhook?version=1`;
      await expect(postWebhook(url, "", {})).resolves.toEqual(unsafe);
      await expect(postWebhook(url, "", {}, { localOrigin: `${localOrigin}/` })).resolves.toEqual(
        unsafe,
      );
      await expect(
        postWebhook(url, "", {}, { localOrigin: "http://127.0.0.1:0" }),
      ).resolves.toEqual(unsafe);
      await expect(
        postWebhook(url.replace("127.0.0.1", "127.1"), "", {}, { localOrigin }),
      ).resolves.toEqual(unsafe);
      await expect(
        postWebhook(url.replace("http:", "https:"), "", {}, { localOrigin }),
      ).resolves.toEqual(unsafe);
      await expect(validateDestination(url, { localOrigin })).resolves.toBeUndefined();
      await expect(
        postWebhook(url, "payload", { "X-Signature": "signed" }, { localOrigin }),
      ).resolves.toEqual({ status: 307, error: null });
      expect(seen).toHaveBeenCalledExactlyOnceWith(
        "POST",
        "/webhook?version=1",
        "signed",
        "payload",
      );
      expect(lookup).not.toHaveBeenCalled();
    },
  );
});

it("caps both declared and streamed bodies as well as response headers", async () => {
  const cap = 64 * 1024;
  await withLocalServer(
    (req, res) => {
      if (req.url === "/headers") {
        res.writeHead(200, { "x-oversize": "x".repeat(16 * 1024) }).end();
      } else if (req.url === "/declared") {
        res.writeHead(200, { "content-length": cap + 1 }).flushHeaders();
      } else {
        res.writeHead(200).write(Buffer.alloc(cap));
        res.end(req.url === "/stream" ? "x" : undefined);
      }
    },
    async (localOrigin) => {
      for (const path of ["/headers", "/declared", "/stream"]) {
        await expect(postWebhook(localOrigin + path, "", {}, { localOrigin })).resolves.toEqual({
          status: null,
          error: "response_too_large",
        });
      }
      await expect(postWebhook(localOrigin, "", {}, { localOrigin })).resolves.toEqual({
        status: 200,
        error: null,
      });
    },
  );
});

it("aborts a response that keeps trickling bytes past the total deadline", async () => {
  const closed = Promise.withResolvers<void>();
  await withLocalServer(
    (_req, res) => {
      res.write("first chunk");
      const interval = setInterval(() => res.write("more"), 10);
      res.once("close", () => {
        clearInterval(interval);
        closed.resolve();
      });
    },
    async (localOrigin) => {
      await expect(
        postWebhook(localOrigin, "", {}, { localOrigin, timeoutMs: 150 }),
      ).resolves.toEqual({
        status: null,
        error: "timeout",
      });
      await closed.promise;
    },
  );
});

it("reports a prematurely closed response as a network failure", async () => {
  await withLocalServer(
    (_req, res) => {
      res.writeHead(200, { "content-length": 20 }).flushHeaders();
      res.end("short");
    },
    async (localOrigin) => {
      await expect(postWebhook(localOrigin, "", {}, { localOrigin })).resolves.toEqual({
        status: null,
        error: "network",
      });
    },
  );
});
