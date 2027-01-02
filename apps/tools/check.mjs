import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guides, site } from "../docs/scripts/catalog.mjs";

import { assertPublic } from "./public-data.mjs";

for (const fixture of [
  "dashboard.openapi.json",
  "/api/dashboard",
  "<!-- repo-only:start -->",
  `sd_${"a".repeat(43)}`,
  `SENDOCK_API_KEY=${"x".repeat(32)}`,
  "postgres://user:private@host/db",
]) {
  assert.throws(() => assertPublic(fixture), /Private data/);
}
const read = (path) => readFileSync(path, "utf8");
const temp = mkdtempSync(join(tmpdir(), "sendock-tools-"));
try {
  for (const tool of ["cli", "mcp"]) {
    const cwd = join(temp, tool);
    mkdirSync(cwd);
    writeFileSync(join(cwd, "package.json"), '{"private":true}');
    const manifest = JSON.parse(read(`apps/tools/${tool}/package.json`));
    const archive = join(import.meta.dirname, `dist/sendock-${tool}-${manifest.version}.tgz`);
    assert.equal(manifest.private, true);
    const files = execFileSync("tar", ["tzf", archive], { encoding: "utf8" }).trim().split("\n");
    assert.deepEqual(
      files.sort(),
      ["package.json", "README.md", "LICENSE", ...manifest.files]
        .map((name) => `package/${name}`)
        .sort(),
    );
    execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", archive], {
      cwd,
    });
    const installed = join(cwd, "node_modules", manifest.name);
    assert.equal(read(`${installed}/LICENSE`), read("apps/tools/LICENSE"));
    const bin = join(cwd, "node_modules/.bin", Object.keys(manifest.bin)[0]);
    const run = (args, input = "") =>
      execFileSync(bin, args, {
        cwd,
        input,
        encoding: "utf8",
        timeout: 10000,
        env: { PATH: process.env.PATH },
      });
    if (tool === "cli") {
      assert.equal(read(`${installed}/SDK-LICENSE`), read("sdk/node/LICENSE"));
      assert.equal(JSON.parse(run(["config", "--json"])).keyConfigured, false);
      // Exercise the installed bundle without a server or any real credentials.
      const mock = join(cwd, "mock.mjs");
      writeFileSync(
        mock,
        `globalThis.fetch = async (url, init) => Response.json({
        id: "fixture", count: 1, contacts: [{ email: "private@example.test" }],
        path: url.pathname, body: JSON.parse(init.body),
      });`,
      );
      const invoke = (args, input = "") =>
        execFileSync(process.execPath, ["--import", mock, bin, ...args], {
          cwd,
          input,
          encoding: "utf8",
          env: { SENDOCK_DEV_KEY: "fixture" },
          stdio: "pipe",
        });
      const list = { action: "list", limit: 10 };
      const page = JSON.parse(invoke(["marketing", "query", "--json"], JSON.stringify(list)));
      assert.equal(page.path, "/v1/marketing/query");
      assert.deepEqual(page.body, list);
      const change = JSON.stringify({
        action: "upsert",
        contacts: [{ email: "private@example.test" }],
      });
      assert.equal(
        JSON.parse(invoke(["marketing", "change", "--json"], change)).path,
        "/v1/marketing/change",
      );
      assert.doesNotMatch(invoke(["marketing", "change"], change), /private/);
      assert.throws(() => invoke(["send", "--topic-id", "invalid"]), { status: 1 });
      continue;
    }
    assert.equal(read(`${installed}/DOCS-LICENSE`), read("docs/LICENSE"));
    assert.equal(read(`${installed}/openapi.json`), read("apps/docs/dist/openapi.json"));
    const snapshot = JSON.parse(read(`${installed}/guides.json`));
    assert.deepEqual(
      Object.keys(snapshot).sort(),
      Object.values(guides).flatMap(Object.keys).filter(Boolean).sort(),
    );
    for (const [slug, body] of Object.entries(snapshot)) {
      const page = read(`apps/docs/dist/docs/${slug}.md`).replaceAll(
        site,
        "https://sendock.dhem.io",
      );
      assert(body === page, `Stale MCP guide: ${slug}`);
    }
    const messages = [
      {
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "smoke", version: "1" },
        },
      },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/list" },
      {
        id: 3,
        method: "tools/call",
        params: { name: "read_guide", arguments: { guide: "skills" } },
      },
      {
        id: 4,
        method: "tools/call",
        params: { name: "discover_api", arguments: { name: "marketingChange" } },
      },
    ];
    const output = run(
      [],
      `${messages.map((m) => JSON.stringify({ jsonrpc: "2.0", ...m })).join("\n")}\n`,
    );
    const responses = new Map(
      output
        .trim()
        .split("\n")
        .map((line) => {
          const { id, result } = JSON.parse(line);
          return [id, result];
        }),
    );
    assert.deepEqual(
      responses
        .get(2)
        .tools.map((t) => t.name)
        .sort(),
      ["discover_api", "read_guide", "search_docs"],
    );
    assert(responses.get(3).content[0].text === snapshot.skills);
    assert.equal(JSON.parse(responses.get(4).content[0].text).path, "/marketing/change");
  }
  console.log("Verified isolated CLI and MCP installs, public files and snapshot freshness.");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
