import { spawnSync, execFileSync, execFile } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const cli = "apps/tools/dist/cli.js";
function run(args: string[], env: NodeJS.ProcessEnv = {}, input = "") {
  return spawnSync(process.execPath, [cli, "--json", ...args], {
    env,
    input,
    encoding: "utf8",
    timeout: 5000,
  });
}
it("keeps secrets out of diagnostics and confines the dev key to loopback", () => {
  const env = { SENDOCK_DEV_KEY: randomBytes(32).toString("hex") };
  const config = run(["config"], env);
  expect(JSON.parse(config.stdout)).toEqual({
    keyConfigured: true,
    baseUrl: "http://127.0.0.1:3000/v1",
  });
  expect(config.stderr).toBe("");
  for (const url of [
    "http://outside.invalid/v1",
    "https://outside.invalid/v1",
    `https://name:${env.SENDOCK_DEV_KEY}@outside.invalid/v1`,
  ]) {
    const failure = run(["send"], { ...env, SENDOCK_BASE_URL: url });
    expect(failure.status).toBe(1);
    expect(failure.stdout).toBe("");
    expect(failure.stderr.includes(env.SENDOCK_DEV_KEY)).toBe(false);
    expect(JSON.parse(failure.stderr).error.code).toBe("invalid_input");
  }
  expect(
    run(["send", "--api-key", env.SENDOCK_DEV_KEY], env).stderr.includes(env.SENDOCK_DEV_KEY),
  ).toBe(false);
});
it("checks exact webhook bytes offline and never prints event data", () => {
  const key = randomBytes(32);
  const env = { SENDOCK_WEBHOOK_SECRET: `whsec_${key.toString("base64")}` };
  const body =
    JSON.stringify({ id: "evt", type: "email.accepted", version: 1, data: { private: true } }) +
    "\n";
  const ts = Math.floor(Date.now() / 1000).toString();
  const headers = {
    "webhook-id": "evt",
    "webhook-timestamp": ts,
    "webhook-signature": `v1,${createHmac("sha256", key).update(`evt.${ts}.${body}`).digest("base64")}`,
  };
  const verify = (body: string) =>
    run(["webhook", "verify"], env, JSON.stringify({ body, headers }));
  expect(JSON.parse(verify(body).stdout)).toEqual({
    verified: true,
    id: "evt",
    type: "email.accepted",
  });
  expect(JSON.parse(verify(body.trim()).stderr)).toEqual({ error: { code: "invalid_webhook" } });
});
it("uses SDK webhook routes and filters API errors", async () => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.url?.endsWith("/bad"))
      res.writeHead(403).end(JSON.stringify({ error: { code: "forbidden", message: "private" } }));
    else res.end(JSON.stringify({ id: "job", status: "pending", secret: "private" }));
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No port");
    const env = {
      SENDOCK_BASE_URL: `http://127.0.0.1:${address.port}/api/v1`,
      SENDOCK_API_KEY: "local",
    };
    const invoke = (...args: string[]) =>
      promisify(execFile)(process.execPath, [cli, "--json", ...args], { env });
    for (const args of [
      ["test", "hook"],
      ["status", "job"],
    ]) {
      const { stdout } = await invoke("webhook", ...args);
      expect(JSON.parse(stdout)).toEqual({ id: "job", status: "pending" });
    }
    await expect(invoke("status", "bad")).rejects.toMatchObject({
      code: 1,
      stdout: "",
      stderr: '{"error":{"code":"forbidden","status":403}}\n',
    });
    expect(requests).toEqual([
      "POST /api/v1/webhooks/hook/test",
      "GET /api/v1/webhook-deliveries/job",
      "GET /api/v1/emails/bad",
    ]);
  } finally {
    server.close();
  }
});

it("serves only read-only documentation via MCP stdio with no credentials", () => {
  execFileSync(process.execPath, ["apps/tools/snapshot.mjs"], { env: {} });
  const call = (name: string, args: Record<string, string>) => ({
    method: "tools/call",
    params: { name, arguments: args },
  });
  const messages = [
    {
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    },
    { method: "notifications/initialized" },
    { method: "tools/list" },
    call("search_docs", { query: "troubleshooting" }),
    call("read_guide", { guide: "sdk-python" }),
    call("discover_api", {}),
    call("discover_api", { name: "sendEmail" }),
    call("discover_api", { name: "SendEmail" }),
    call("read_guide", { guide: "../package.json" }),
    call("discover_api", { name: "dashboard" }),
    call("read_guide", { guide: "sdk-node" }),
  ];
  const input = `${messages
    .map((message, id) =>
      JSON.stringify({ jsonrpc: "2.0", id: id === 1 ? undefined : id, ...message }),
    )
    .join("\n")}\n`;
  const proc = spawnSync(process.execPath, ["apps/tools/dist/mcp.js"], {
    env: {},
    encoding: "utf8",
    input,
    timeout: 5000,
  });
  expect(proc.status).toBe(0);
  expect(proc.stderr).toBe("");
  const results = Object.fromEntries(
    proc.stdout
      .trim()
      .split("\n")
      .map((line) => {
        const { id, result } = JSON.parse(line);
        return [id, result];
      }),
  );
  expect(results[0].serverInfo.name).toBe("sendock-docs");
  expect(results[2].tools.map((t: { name: string }) => t.name).sort()).toEqual([
    "discover_api",
    "read_guide",
    "search_docs",
  ]);
  const text = (id: number) => results[id].content[0].text;
  expect(text(3)).toContain("delivery");
  expect(text(4)).toContain("send_email");
  expect(text(5)).toContain("getEmail");
  expect(text(5)).not.toContain("dashboard");
  expect(JSON.parse(text(6))).toMatchObject({ method: "POST", path: "/emails" });
  expect(text(7)).toContain("subject");
  expect(results[8].isError).toBe(true);
  expect(results[9].isError).toBe(true);
  expect(text(10)).toContain("sendEmail");
});
