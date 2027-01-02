import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import express from "express";
import { compose, token } from "../integration/compose.js";

const local = "00000000-0000-4000-8000-000000000001";
const owner = "owner@example.test";
const password = randomBytes(24).toString("hex");
const secret = () => randomBytes(32).toString("hex");
const children: ChildProcess[] = [];
let dir: string, base: string, pit: string, api: string;
let files: Server | undefined;
function port(name: string, internal: number) {
  return compose("port", name, String(internal)).split(":").at(-1);
}
test.beforeAll(async ({ browserName: _browserName }, info) => {
  dir = await mkdtemp(join(tmpdir(), "sendock-ui-"));
  compose("up", "-d", "--wait", "postgres", "redis", "mailpit");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  server.close();
  await once(server, "close");
  api = `http://127.0.0.1:${address.port}`;
  base = api;
  const standaloneFiles = info.project.name === "static";
  if (standaloneFiles) {
    const app = express();
    app.get("/config.json", (_, res) =>
      res.json({
        apiBase: api,
        auth: { mode: "standalone", github: false, registration: "invite" },
      }),
    );
    app.use(express.static("apps/dashboard/dist"));
    app.get("/{*splat}", (_, res) => res.sendFile("index.html", { root: "apps/dashboard/dist" }));
    files = app.listen(0, "127.0.0.1");
    await once(files, "listening");
    const hosted = files.address();
    if (!hosted || typeof hosted === "string") throw new Error("Missing static port");
    base = `http://127.0.0.1:${hosted.port}`;
  }
  pit = `http://127.0.0.1:${port("mailpit", 8025)}/api/v1`;
  const env = {
    PATH: process.env.PATH,
    NODE_ENV: "development",
    PORT: String(address.port),
    DATABASE_URL: `postgres://sendock:local-only@127.0.0.1:${port("postgres", 5432)}/sendock_dev`,
    REDIS_URL: `redis://127.0.0.1:${port("redis", 6379)}`,
    SENDOCK_DASHBOARD: "standalone",
    SENDOCK_AUTH_SECRET: secret(),
    SENDOCK_API_ORIGIN: api,
    SENDOCK_UI_ORIGIN: base,
    SENDOCK_STATIC: String(!standaloneFiles),
    SENDOCK_ALLOW_ORG_CREATION: "true",
    SENDOCK_MAILPIT: "true",
    SENDOCK_DEV_KEY: token,
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: port("mailpit", 1025),
    SENDOCK_AUTH_SMTP_HOST: "127.0.0.1",
    SENDOCK_AUTH_SMTP_PORT: port("mailpit", 1025),
    SENDOCK_AUTH_FROM: "accounts@sendock.test",
  };
  for (const command of ["migrate", "seed", "owner"])
    execFileSync(
      process.execPath,
      [
        `apps/runtime/dist/${command}.js`,
        ...(command === "owner" ? [join(dir, "setup"), owner, local] : []),
      ],
      { env, stdio: "ignore" },
    );
  for (const app of ["server", "worker"])
    children.push(
      spawn(process.execPath, [`apps/${app}/dist/index.js`], {
        env,
        stdio: ["ignore", "ignore", "inherit"],
      }),
    );
  await expect
    .poll(() =>
      fetch(`${api}/health`)
        .then((r) => r.ok)
        .catch(() => false),
    )
    .toBeTruthy();
});
test.afterAll(async () => {
  files?.close();
  try {
    for (const child of children.reverse()) if (child.kill()) await once(child, "exit");
  } finally {
    compose("down", "--volumes");
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});
async function message(subject: string, to: string) {
  let id = "";
  await expect
    .poll(async () => {
      const { messages } = await (await fetch(`${pit}/messages`)).json();
      id = messages.find(
        (m: { Subject: string; To: { Address: string }[] }) =>
          m.Subject === subject && m.To[0]?.Address === to,
      )?.ID;
      return !!id;
    })
    .toBeTruthy();
  const { Text } = await (await fetch(`${pit}/message/${id}`)).json();
  const link = String(Text).match(/http:\/\/127\.0\.0\.1:\d+\/\S+/)?.[0];
  if (link && ![base, api].includes(new URL(link).origin))
    throw new Error("Unexpected non-fixture link");
  return link ?? "";
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function signIn(page: Page, email = owner, pass = password) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(pass);
  await button(page, "Sign in").click();
}
async function register(page: Page, name: string, email: string) {
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await button(page, "Create account").click();
  await expect(page.getByText("Check your email")).toBeVisible();
  await page.goto(await message("Verify your Sendock email", email));
  await expect(page.getByText(/Email verified/)).toBeVisible();
  await signIn(page, email);
  await button(page, "Accept invitation").click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
}
async function inspect(page: Page, name: string) {
  for (const width of [1280, 820, 390, 320])
    for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      await page.evaluate(() => document.fonts.ready);
      const label = `${name} ${width}px ${colorScheme}`;
      expect
        .soft(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label)
        .toBeTruthy();
      for (const table of await page.locator(".table-wrap").all()) {
        expect
          .soft(await table.evaluate((el) => el.scrollWidth <= el.clientWidth), `${label} table`)
          .toBeTruthy();
      }
      if (process.env.SENDOCK_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.SENDOCK_SCREENSHOTS, `${name}-${width}-${colorScheme}.png`),
          fullPage: true,
        });
    }
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function inspectWebhooks(page: Page) {
  // Keep DNS and delivery entirely out of this browser fixture.
  const createdAt = new Date().toISOString();
  const hook = {
    id: randomUUID(),
    createdAt,
    url: "https://events.example.test/notifications/transactional-email",
    enabled: true,
    events: ["email.accepted", "email.failed"],
  };
  const delivery = {
    id: randomUUID(),
    endpointId: hook.id,
    eventId: randomUUID(),
    type: "email.accepted",
    status: "failed",
    attempts: 1,
    replays: 0,
    createdAt,
    nextAttemptAt: null,
  };
  const attempt = {
    id: randomUUID(),
    attempt: 1,
    startedAt: createdAt,
    finishedAt: createdAt,
    httpStatus: 503,
    error: "http",
  };
  const list = (item: unknown) => ({ data: [item], nextCursor: null });
  const detail = `webhook-deliveries/${delivery.id}`;
  for (const [path, json] of Object.entries({
    webhooks: list(hook),
    [`webhooks/${hook.id}/deliveries`]: list(delivery),
    [detail]: delivery,
    [`${detail}/attempts`]: list(attempt),
    [`${detail}/payload`]: {
      version: 1,
      id: delivery.eventId,
      type: delivery.type,
      timestamp: createdAt,
      data: {
        emailId: randomUUID(),
        recipientId: randomUUID(),
        attempt: 0,
        source: "sendock",
        reason: null,
      },
    },
  })) {
    await page.route(`**/organizations/${local}/${path}`, (route) =>
      route.fulfill({
        json,
        headers: {
          "access-control-allow-origin": base,
          "access-control-allow-credentials": "true",
        },
      }),
    );
  }
  await button(page, "Refresh").click();
  await expect(page.getByText(hook.url)).toBeVisible();
  await inspect(page, "webhooks");
  await button(page, "Deliveries").click();
  await expect(button(page, "Inspect")).toBeVisible();
  await inspect(page, "deliveries");
  await button(page, "Inspect").click();
  await expect(page.getByText("HTTP 503")).toBeVisible();
  await expect(page.locator("pre")).toContainText(delivery.eventId);
  await inspect(page, "diagnostics");
  await button(page, "Replay").click();
  await expect(button(page, "Confirm replay")).toBeVisible();
  await page.keyboard.press("Escape");
  await button(page, "Back to deliveries").click();
  await button(page, "Back to endpoints").click();
  await expect(button(page, "Deliveries")).toBeVisible();
}

test("invitation-only onboarding, Mailpit submission, team, session security and recovery", async ({
  page,
  browser,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.name));
  const signup = `${api}/api/auth/sign-up/email`;
  const data = { name: "Uninvited", email: "unknown@example.test", password };
  expect((await request.post(signup, { data, headers: { Origin: base } })).status()).toBe(403);
  expect(
    (await request.post(signup, { data, headers: { Origin: "https://example.test" } })).status(),
  ).toBe(403);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/config.json",
    async (route) => {
      await held;
      await route.abort();
    },
    { times: 1 },
  );
  await page.goto(base);
  await expect(page.getByText("Loading…").first()).toBeVisible();
  release();
  await expect(page.getByRole("alert")).toContainText("configuration");
  await button(page, "Retry").click();
  await expect(button(page, "Sign in")).toBeVisible();
  await inspect(page, "signin");
  await page.getByText("Set up an installation").click();
  await page.getByLabel("Setup code").fill((await readFile(join(dir, "setup"), "utf8")).trim());
  await button(page, "Continue").click();
  await register(page, "Avery Park", owner);
  await expect(button(page, "Create API key")).toBeVisible();
  await inspect(page, "overview");
  await page.getByRole("link", { name: "Skip navigation" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await button(page, "Jump to page").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Find a page")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(page, "Jump to page")).toBeFocused();
  await button(page, "Create API key").click();
  await expect(page.getByRole("alert")).toContainText("Enter a name");
  await page.getByLabel("Name", { exact: true }).fill("Local receipts");
  await button(page, "Create API key").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await button(page, "Done").click();
  await expect(page.getByLabel("From", { exact: true })).toHaveValue("hello@sendock.test");
  // A session refresh may fail after a successful send. The returned email ID
  // must still open the correct receipt without retrying the send.
  await page.route("**/api/dashboard/session", (route) => route.abort(), { times: 1 });
  const accepted = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/emails"),
  );
  await button(page, "Send test email").click();
  const { id } = await (await accepted).json();
  await expect(page.getByText("Could not refresh your session.")).toBeVisible();
  await page.getByText("View test email").click();
  await expect(page.getByText(/Mailpit accepted the message/)).toBeVisible();
  await expect(
    page.getByRole("list").filter({ hasText: "Sendock" }).getByText("Submitted", { exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.get("messageId")).toBe(id);
  await expect(page.getByText(id, { exact: true })).toBeVisible();
  await button(page, "Retry").click();
  await expect(page.getByText("Could not refresh your session.")).toHaveCount(0);
  await message("Sendock test email", "reader@example.test");
  await inspect(page, "receipt");
  await page.getByRole("link", { name: /Back to emails/ }).click();
  await page.getByRole("searchbox").fill("reader@example.test");
  await page.getByRole("combobox", { name: "Status" }).selectOption("submitted");
  await button(page, "Apply").click();
  await page.getByRole("link", { name: "Accepted ↓" }).click();
  await expect(page).toHaveURL(/sort=asc/);
  await page.reload();
  await expect(page.getByRole("link", { name: "Sendock test email" })).toBeVisible();
  await inspect(page, "email-history");
  await expect(page.getByRole("navigation").getByRole("link", { name: "Emails" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.getByRole("link", { name: "Sendock test email" }).click();
  await expect(page.getByText(id, { exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Find a page…").fill(" domains ");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Domains", exact: true })).toBeVisible();
  await expect(button(page, "Inspect sendock.test")).toBeVisible();
  await inspect(page, "domains");
  const navigation = page.getByRole("navigation", { name: "Workspace" });
  await navigation.getByRole("link", { name: "Contacts" }).click();
  await button(page, "Add contact").click();
  const profile = page.getByRole("dialog");
  await profile.getByLabel("Email").fill("profile@example.test");
  await button(page, "Save contact").click();
  await expect(button(page, "profile@example.test")).toBeVisible();
  await page.reload();
  await button(page, "profile@example.test").click();
  await expect(profile.getByText("Pending", { exact: true }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await inspect(page, "contacts");
  const response = Promise.withResolvers<void>();
  await page.route(
    "**/organizations/*/webhooks",
    async (route) => {
      await response.promise;
      await route.abort();
    },
    { times: 1 },
  );
  await navigation.getByRole("link", { name: "Webhooks" }).click();
  await expect(page.getByRole("main").getByRole("status")).toContainText("Loading");
  response.resolve();
  await expect(page.getByRole("alert")).toBeVisible();
  await button(page, "Retry").click();
  await expect(page.getByText("No endpoints")).toBeVisible();
  await button(page, "Add endpoint").click();
  await page.getByLabel("email.accepted").check();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(page.getByLabel("email.accepted")).toBeChecked();
  await page.keyboard.press("Escape");
  await inspectWebhooks(page);
  await navigation.getByRole("link", { name: "Suppressions" }).click();
  await button(page, "Add suppression").click();
  await page.getByLabel("Recipient email", { exact: true }).fill("fixture@example.test");
  await button(page, "Confirm add suppression").click();
  await expect(page.getByText("fixture@example.test", { exact: true })).toBeVisible();
  await inspect(page, "suppressions");
  await button(page, "Remove").click();
  await button(page, "Confirm remove suppression").click();
  await expect(page.getByText(/^Removed /)).toBeVisible();
  await navigation.getByRole("link", { name: "Usage" }).click();
  await expect(page.getByText("Daily breakdown")).toBeVisible();
  await page.getByLabel("Date range").selectOption("7");
  await expect(page.locator("tbody tr")).toHaveCount(7);
  await inspect(page, "usage");
  await navigation.getByRole("link", { name: "Overview" }).click();
  await expect(page.getByRole("link", { name: "Sendock test email" })).toBeVisible();
  await page.getByRole("link", { name: "Latest test email" }).click();
  await expect(page.getByText(id, { exact: true })).toBeVisible();
  await navigation.getByRole("link", { name: "API Keys" }).click();
  await expect(page.getByText("Local receipts")).toBeVisible();
  await inspect(page, "keys");
  await button(page, "Create API key").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Delivery reader");
  await dialog.getByLabel("Sending domain").selectOption("");
  await dialog.getByLabel("emails:read").check();
  await dialog.getByRole("button", { name: "Create API key" }).click();
  await button(page, "Done").click();
  for (const action of ["Expire", "Rotate", "Revoke"]) {
    await button(page, "Delivery reader").click();
    await button(page, action).click();
    if (action === "Expire") await dialog.getByLabel(/Expires at/).fill("2099-01-01T12:00");
    await button(page, `Confirm ${action.toLowerCase()}`).click();
    if (action === "Rotate") await button(page, "Done").click();
    await expect(dialog).toHaveCount(0);
  }
  await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const drawer = button(page, "Open navigation");
  await drawer.focus();
  await page.keyboard.press("Enter");
  await expect(button(page, "Close navigation")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeFocused();
  await drawer.click();
  await button(page, "light theme").click();
  await page.getByRole("link", { name: "Settings" }).click();
  await button(page, "Invite member").click();
  const viewer = "delivery-observability.viewer@example.test";
  await page.getByLabel("Email", { exact: true }).fill(viewer);
  await page.getByRole("combobox", { name: /Role/ }).selectOption("viewer");
  await button(page, "Send invitation").click();
  await expect(page.getByText(viewer, { exact: true })).toBeVisible();
  const second = await browser.newPage();
  await second.goto(base);
  await signIn(second);
  await expect(second.getByRole("heading", { name: "Overview" })).toBeVisible();
  await second.goto(await message("Join a team on Sendock", viewer));
  await button(second, "Accept invitation").click();
  await expect(second.getByRole("alert")).toContainText("another email");
  await button(second, "Sign in with a different account").click();
  await button(second, "Create account").click();
  await register(second, "Jamie Reed", viewer);
  await expect(second.getByRole("navigation").getByRole("link")).toHaveText([
    "Overview",
    "Emails",
    "Usage",
    "Settings",
  ]);
  await expect(button(second, "Dismiss setup checklist")).toHaveCount(0);
  await second.keyboard.press("Control+k");
  await second.getByLabel("Find a page").fill("domains");
  await expect(second.getByText("No matching pages")).toBeVisible();
  await second.keyboard.press("Escape");
  await second.getByRole("navigation").getByText("Settings").click();
  await expect(second.getByText("Members", { exact: true })).toBeVisible();
  await expect(button(second, "Invite member")).toHaveCount(0);
  await second.goto(`${base}/${local}/domains`);
  await second.getByRole("link", { name: "Back to overview" }).click();
  await expect(second).toHaveURL(`${base}/${local}/overview`);
  // A confirmed denial followed by a network error must not restore cached grants.
  await second.route(
    "**/api/dashboard/session",
    (route) =>
      route.fulfill({
        status: 403,
        headers: {
          "access-control-allow-origin": base,
          "access-control-allow-credentials": "true",
        },
        json: { error: { code: "forbidden" } },
      }),
    { times: 1 },
  );
  await second.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(second.getByRole("alert")).toContainText("Your role does not allow");
  await second.route("**/api/dashboard/session", (route) => route.abort(), { times: 1 });
  const failed = second.waitForEvent("requestfailed", (request) =>
    request.url().endsWith("/session"),
  );
  await button(second, "Retry").click();
  await failed;
  await expect(second.getByRole("heading", { name: "Overview" })).toHaveCount(0);
  await button(second, "Retry").click();
  await expect(second.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(button(page, "light theme")).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.getByText("Jamie Reed")).toBeVisible();
  await button(page, "system theme").click();
  await inspect(page, "settings");
  await button(page, "Manage Jamie Reed").click();
  await page.getByRole("menuitem", { name: "Change role" }).click();
  await page.getByRole("combobox", { name: /Role/ }).selectOption("developer");
  await button(page, "Change role").click();
  await expect(page.getByText("developer", { exact: true })).toBeVisible();
  const refreshGrants = () =>
    second.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await refreshGrants();
  await second.getByRole("navigation").getByRole("link", { name: "Domains" }).click();
  await button(second, "Add domain").click();
  await expect(second.getByRole("dialog")).toBeVisible();
  await button(page, "Manage Jamie Reed").click();
  await page.getByRole("menuitem", { name: "Change role" }).click();
  await page.getByRole("combobox", { name: /Role/ }).selectOption("viewer");
  await button(page, "Change role").click();
  await expect(page.getByText("viewer", { exact: true })).toBeVisible();
  await refreshGrants();
  await expect(second.getByText("Page unavailable")).toBeVisible();
  await expect(second.getByRole("dialog")).toHaveCount(0);
  await second.close();
  await button(page, "Switch organization: Local").click();
  await page.getByRole("menuitem", { name: "Create organization" }).click();
  await page.getByLabel("Organization name").fill("Second");
  await button(page, "Create organization").click();
  await expect(button(page, "Switch organization: Second")).toBeVisible();
  await navigation.getByText("Emails").click();
  await expect(page.getByText("No emails found")).toBeVisible();
  await expect(page.getByText("Sendock test email")).toHaveCount(0);
  await navigation.getByText("API Keys").click();
  await expect(page.getByText("No API keys yet")).toBeVisible();
  await page.getByRole("navigation").getByText("Domains").click();
  await expect(page.getByText(/No sending domains/)).toBeVisible();
  await expect(button(page, "Add domain")).toHaveCount(1);
  await button(page, "Add domain").click();
  await page.getByLabel("Domain name").fill("receipt.example.test");
  await page.getByRole("dialog").getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByText("Ownership record")).toBeVisible();
  await button(page, "Disable domain").click();
  await button(page, "Confirm disable").click();
  await expect(page.getByText("Disabled", { exact: true })).toBeVisible();
  await button(page, "Inspect receipt.example.test").click();
  await button(page, "Delete domain").click();
  await button(page, "Confirm delete").click();
  await expect(page.getByText("No sending domains")).toBeVisible();
  await button(page, "Switch organization: Second").click();
  await page.getByRole("menuitem", { name: "Local" }).click();
  await button(page, "Dismiss setup checklist").click();
  await expect(button(page, "Show setup checklist")).toBeVisible();
  await page.reload();
  await button(page, "Show setup checklist").click();
  const other = await browser.newPage();
  await other.goto(base);
  await signIn(other);
  await expect(other.getByRole("heading", { name: "Overview" })).toBeVisible();
  await button(page, "Account menu").click();
  await page.getByRole("menuitem", { name: "Session security" }).click();
  await button(page, "Sign out other sessions").click();
  await expect(page.getByText("Other sessions signed out.")).toBeVisible();
  await other.reload();
  await expect(button(other, "Sign in")).toBeVisible();
  await other.getByText("Forgot password?").click();
  await other.getByLabel("Email", { exact: true }).fill(owner);
  await button(other, "Send reset link").click();
  await other.goto(await message("Reset your Sendock password", owner));
  const updated = secret();
  await other.getByLabel("New password").fill(updated);
  await button(other, "Set new password").click();
  await expect(button(other, "Sign in")).toBeVisible();
  await other.close();
  await page.reload();
  await signIn(page, owner, updated);
  await button(page, "Account menu").click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await expect(button(page, "Sign in")).toBeVisible();
  let limited = false;
  for (let i = 0; i < 6; i++) {
    const attempt = await request.post(signup, {
      data,
      headers: { Origin: base, "X-Sendock-Client-IP": `192.0.2.${i}` },
    });
    if (attempt.status() === 429) {
      limited = true;
      break;
    }
  }
  expect(limited).toBe(true);
  expect(errors).toEqual([]);
});
