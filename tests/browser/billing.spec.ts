import { expect, test, type Page } from "@playwright/test";
import type {
  BillingAction,
  BillingPlan,
  BillingView,
} from "../../apps/dashboard/src/billing-types.js";

const origin = "http://127.0.0.1:43210";
const org = "00000000-0000-4000-8000-000000000002";
const route = `/${org}/billing`;
const plan: BillingPlan = {
  id: "old-id",
  name: "Legacy",
  interval: "month",
  priceCents: 1700,
  emails: 8000,
  domains: 2,
  members: 4,
  daily: null,
  contacts: 300,
  retentionDays: 21,
  overageCentsPerThousand: 27,
  action: null,
};

// Exercise the built UI against an in-memory host only. No identity service or external checkout.
async function fixture(page: Page, role: string, enabled: boolean, checkout = false) {
  const actions: BillingAction[] = [];
  let reads = 0;
  const view: BillingView = {
    current: plan.id,
    plans: [
      plan,
      { ...plan, id: "new-id", name: "Large", priceCents: 2700, action: "upgrade" },
      {
        ...plan,
        id: "base",
        name: "Basic",
        priceCents: 0,
        daily: 7,
        overageCentsPerThousand: null,
        action: "cancel",
      },
    ],
    start: "2026-02-15T15:00:00Z",
    end: "2026-03-15T15:00:00Z",
    renews: true,
    pending: null,
    portal: true,
    payment: "Payment due",
    warning: "Update your payment method.",
    approval: "sandbox",
    usage: { consumed: 7200, billable: 6900, today: 83, domains: 1, members: 3, threshold: 90 },
    settings: { overages: false, capCents: 0, reserve: 200 },
  };
  if (checkout) {
    view.current = "base";
    view.plans = view.plans.map((p) => ({ ...p, action: p.id === "new-id" ? "checkout" : null }));
    view.warning = null;
    view.portal = false;
  }
  await page.route("**/*", async (intercept) => {
    const req = intercept.request();
    const url = new URL(req.url());
    if (checkout && url.href === "https://checkout.example.test/session")
      return intercept.fulfill({ contentType: "text/html", body: "Checkout fixture" });
    if (url.origin !== origin) return intercept.abort();
    const path = url.pathname;
    if (path === route || /^\/assets\/[\w.-]+$/.test(path) || path === "/mark.svg")
      return intercept.fulfill({
        path: `apps/dashboard/dist${path === route ? "/index.html" : path}`,
      });
    if (path === "/config.json")
      return intercept.fulfill({
        json: {
          apiBase: origin,
          ...(enabled && { hostedBilling: true }),
          auth: { mode: "standalone", registration: "invite", github: false },
        },
      });
    if (path === "/api/dashboard/session")
      return intercept.fulfill({
        json: {
          user: {
            id: "00000000-0000-4000-8000-000000000001",
            name: "Test",
            email: "owner@example.test",
          },
          organizations: [
            { id: org, name: "Example", role, permissions: [], dismissed: true, lastEmailId: null },
          ],
          allowCreate: false,
          provider: { kind: "smtp", mailpit: true },
        },
      });
    if (
      path !== `/api/dashboard/organizations${route}` ||
      req.headers()["x-sendock-dashboard"] !== "1"
    )
      return intercept.abort();
    if (req.method() === "GET") {
      reads++;
      return intercept.fulfill({ json: view });
    }
    const action: BillingAction = req.postDataJSON();
    actions.push(action);
    if (action.action === "portal")
      return intercept.fulfill({ json: { url: "javascript:alert(1)" } });
    if (action.action === "request") view.approval = "pending";
    if (action.action === "settings")
      view.settings = {
        overages: action.overages,
        capCents: action.capCents,
        reserve: action.reserve,
      };
    if (action.action === "plan" && checkout)
      return intercept.fulfill({ json: { url: "https://checkout.example.test/session" } });
    if (action.action === "plan") view.pending = "Switch scheduled";
    return intercept.fulfill({ status: 204 });
  });
  await page.goto(origin + route);
  return { actions, reads: () => reads };
}

for (const [role, enabled] of [
  ["owner", false],
  ["admin", true],
] as const) {
  test(`no hosted requests for ${role} with extension ${enabled ? "on" : "off"}`, async ({
    page,
  }) => {
    const host = await fixture(page, role, enabled);
    await expect(page.getByText("Page unavailable")).toBeVisible();
    await expect(page.getByRole("link", { name: "Billing" })).toHaveCount(0);
    expect(host.reads()).toBe(0);
    expect(host.actions).toEqual([]);
  });
}

test("host checkout only sends the selected key after confirmation", async ({ page }) => {
  const host = await fixture(page, "owner", true, true);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await page.getByRole("button", { name: "Choose Large" }).click();
  expect(host.actions).toEqual([]);
  await page.getByRole("button", { name: "Continue to checkout" }).click();
  await expect(page.getByText("Checkout fixture")).toBeVisible();
  expect(host.actions).toEqual([{ action: "plan", plan: "new-id" }]);
});

test("hosted owner: usage, limits, review, confirmation and safe redirects", async ({ page }) => {
  const host = await fixture(page, "owner", true);
  await expect(page.getByText("Update your payment method.")).toBeVisible();
  await expect(page.getByText(/reached 90%/)).toBeVisible();
  for (const theme of ["dark", "light"]) {
    await page.evaluate((mode) => {
      document.documentElement.dataset.theme = mode;
    }, theme);
    for (const width of [1280, 820, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
  }
  await page.getByRole("checkbox", { name: /Allow paid overages/ }).check();
  const amount = page.getByLabel(/Overage spending limit/);
  await amount.fill("3.999");
  await page.getByRole("button", { name: "Save controls" }).click();
  await expect(page.getByText(/positive dollar amount/)).toBeVisible();
  expect(host.actions).toEqual([]);
  await amount.fill("33.09");
  await page.getByLabel("Reserve for transactional emails").fill("440");
  await page.getByRole("button", { name: "Save controls" }).click();
  await expect(page.getByText("Usage controls saved.")).toBeVisible();
  expect(host.actions).toEqual([
    { action: "settings", overages: true, capCents: 3309, reserve: 440 },
  ]);
  const useCase = "Order receipts after checkout";
  await page.getByLabel(/What will you send/).fill(useCase);
  await page.getByRole("button", { name: "Request production access" }).click();
  await expect(page.getByText("Review in progress")).toBeVisible();
  expect(host.actions[1]).toEqual({ action: "request", useCase });
  await page.getByRole("button", { name: "Cancel subscription" }).click();
  await expect(page.getByText(/current plan continues/)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Upgrade to Large" }).click();
  await expect(page.getByText(/prorated charge/)).toBeVisible();
  await page.getByRole("button", { name: "Confirm change" }).click();
  await expect(page.getByText("Switch scheduled")).toBeVisible();
  expect(host.actions[2]).toEqual({ action: "plan", plan: "new-id" });
  await page.getByRole("button", { name: "Billing portal" }).click();
  await expect(page.getByText("Invalid billing destination.")).toBeVisible();
  expect(page.url()).toBe(origin + route);
});
