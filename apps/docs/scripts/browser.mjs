import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { preview } from "astro";
import { operations } from "./catalog.mjs";

const host = "127.0.0.1";
const server = await preview({ server: { host, port: 0 } });
const origin = `http://${host}:${server.port}`;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({
    baseURL: origin,
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const failures = [];
  page.on("pageerror", () => failures.push("Browser script error"));
  page.on("console", (msg) => {
    if (msg.text().includes("fixture-only")) failures.push("Leaked editor contents");
  });
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (
      url.origin !== origin ||
      req.method() !== "GET" ||
      req.headers().authorization ||
      (["xhr", "fetch"].includes(req.resourceType()) && !url.pathname.startsWith("/pagefind/"))
    ) {
      failures.push("Unexpected network request");
      return route.abort();
    }
    return route.continue();
  });
  await page.goto("/docs/");
  await page.getByRole("tab", { name: "Python" }).click();
  await page.locator('[role="tabpanel"]:visible button[data-code]').click();
  assert((await page.evaluate(() => navigator.clipboard.readText())).includes("import requests"));
  await page.locator("[data-open-modal]").click();
  await page.locator("dialog input").fill("idempotency");
  await expect(page.locator('dialog a[href*="/docs/delivery/"]').first()).toBeVisible();
  await page.keyboard.press("Escape");
  for (const op of operations) {
    await page.goto(`/docs/${op.slug}/`);
    await page.locator("[data-config]").click();
    const output = page.locator(".explorer pre");
    await expect(output).toContainText("Mock HTTP 2");
    if (op.operationId !== "sendEmail") continue;
    await page.locator("#payload").fill("{");
    await page.locator("[data-config]").click();
    await expect(output).toContainText("Invalid JSON");
    await page.locator("#payload").fill('{"body":{"unexpected":"fixture-only"}}');
    await page.locator("[data-config]").click();
    await expect(output).toContainText("does not match");
    assert(
      !(await page.evaluate(() =>
        JSON.stringify([localStorage, sessionStorage, document.cookie]).includes("fixture-only"),
      )),
    );
    await page.locator("[data-reset]").click();
    await expect(output).toBeHidden();
  }
  for (const width of [1280, 820, 390, 320]) {
    await page.emulateMedia({ colorScheme: width <= 390 ? "dark" : "light" });
    await page.setViewportSize({ width, height: 800 });
    for (const path of [
      "/docs/",
      "/docs/reference/send-email/",
      "/docs/agents/",
      "/docs/skills/",
    ]) {
      await page.goto(path);
      await page.evaluate(() => document.fonts.ready);
      if (path === "/docs/agents/" || path === "/docs/skills/") {
        const mcp = path === "/docs/agents/";
        const setup = page.locator(".agent-setup");
        await expect(setup.getByRole("tab")).toHaveCount(10);
        const copy = async (label, expected) => {
          await setup.getByRole("tab", { name: label, exact: true }).click();
          const panel = setup.getByRole("tabpanel");
          await panel.locator("button[data-code]").click();
          await expect
            .poll(() => page.evaluate(() => navigator.clipboard.readText()))
            .toContain(expected);
        };
        if (!mcp)
          await expect(setup.getByRole("tab", { name: "Custom / Other" })).toHaveAttribute(
            "aria-selected",
            "true",
          );
        await copy("Antigravity CLI (agy)", mcp ? "agy mcp add sendock" : "-a antigravity-cli");
        await copy(
          "Custom / Other",
          mcp ? "Install the read-only Sendock" : "Install the Sendock agent skill",
        );
        if (mcp) {
          await setup.locator("summary").click();
          const input = setup.locator("input");
          await input.fill("relative/mcp.js");
          await expect(setup.locator("#cursor-install")).toBeHidden();
          const file = "/opt/Sendock docs/é/mcp.js";
          await input.fill(file);
          const config = { command: "node", args: [file] };
          const cursor = new URL(await setup.locator("#cursor-install").getAttribute("href"));
          assert.deepEqual(
            JSON.parse(Buffer.from(cursor.searchParams.get("config"), "base64").toString()),
            config,
          );
          const vscode = new URL(await setup.locator("#vscode-install").getAttribute("href"));
          assert.deepEqual(JSON.parse(decodeURIComponent(vscode.search.slice(1))), {
            name: "sendock",
            ...config,
          });
        }
      }
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `Overflow: ${path} at ${width}`,
      );
    }
  }
  assert.deepEqual(failures, []);
  console.log(
    `Verified search, copy, offline explorer on ${operations.length} operations and responsive layouts.`,
  );
} finally {
  await browser?.close();
  await server.stop();
}
