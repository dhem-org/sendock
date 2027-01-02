import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  marketingQuery,
  marketingChange,
  type MarketingChange,
  type MarketingQuery,
} from "@sendock/contracts";

test.use({
  launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
});
// Intercept every request, including static files. This exercises the production bundle offline.
test("contacts and permission-based marketing", async ({ page }) => {
  const dist = join(import.meta.dirname, "../../apps/dashboard/dist");
  const origin = "https://dashboard.test";
  const id = crypto.randomUUID();
  const contact = {
    id,
    email: "first@example.com",
    status: "unsubscribed",
    createdAt: "2025-01-01T00:00:00Z",
    tags: ["a".repeat(100)],
  };
  const audience = { id, name: "Members", count: 0 };
  const topic = { id, name: "Updates", subscribed: false };
  const permissions = ["contacts:read", "contacts:write", "marketing:manage"];
  const changes: MarketingChange[] = [];
  let failLastBatch = true;
  const queries: MarketingQuery[] = [];
  await page.route("**/*", async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === "/config.json")
      return route.fulfill({
        json: {
          apiBase: origin,
          auth: { mode: "standalone", registration: "closed", github: false },
        },
      });
    if (pathname === "/api/dashboard/session")
      return route.fulfill({
        json: {
          user: { id, name: "Owner", email: "owner@example.com" },
          organizations: [
            { id, name: "Test", role: "owner", permissions, dismissed: true, lastEmailId: null },
          ],
          allowCreate: false,
          provider: { kind: "smtp", mailpit: false },
        },
      });
    if (pathname.startsWith(`/api/dashboard/organizations/${id}/marketing/`)) {
      expect(req.method()).toBe("POST");
      if (pathname.endsWith("/change")) {
        const change = marketingChange.parse(req.postDataJSON());
        changes.push(change);
        if (
          change.action === "upsert" &&
          change.contacts[0]?.email === "a200@example.com" &&
          failLastBatch
        ) {
          failLastBatch = false;
          return route.abort();
        }
        return route.fulfill({
          json: change.action === "consent" ? { confirmationUrl: `${origin}/confirm` } : {},
        });
      }
      const query = marketingQuery.parse(req.postDataJSON());
      queries.push(query);
      if (query.action === "overview")
        return route.fulfill({
          json: {
            count: 1,
            audiences: [audience],
            topics: [topic],
            segments: [],
            settings: {
              enabled: false,
              available: true,
              sender: null,
              reservation: 250,
              monthlyLimit: 500,
              configuredReservation: 30,
              configuredMonthlyLimit: null,
              contactLimit: 2000,
              used: 1,
            },
          },
        });
      return route.fulfill({
        json: {
          count: 1,
          contacts: [contact],
          topics: [topic],
          audiences: changes.some((c) => c.action === "membership") ? [audience] : [],
          history: [],
          cursor: query.action === "list" && !query.cursor && query.limit === 25 ? id : null,
        },
      });
    }
    if (pathname.startsWith("/assets/") || pathname === "/mark.svg")
      return route.fulfill({ path: join(dist, pathname) });
    if (pathname === `/${id}/contacts`) return route.fulfill({ path: join(dist, "index.html") });
    return route.abort();
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const noOverflow = async () =>
    expect(
      await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll("[role=dialog],.table-wrap")]
          .map((el) => el.scrollWidth - el.clientWidth)
          .filter((n) => n > 1),
      ),
    ).toEqual([]);
  await page.goto(`${origin}/${id}/contacts`);
  await expect(button(contact.email)).toBeVisible();
  for (const width of [1280, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await noOverflow();
    }
  }
  await page.getByLabel("Select page").check();
  await page.getByLabel("Choose audience").selectOption(id);
  await button("Add to audience").click();
  await expect(button("Add to audience")).toHaveCount(0);
  expect(changes.at(-1)).toMatchObject({ action: "membership", member: true, ids: [id] });
  await button("Next").click();
  await expect(button("Previous")).toBeVisible();
  expect(queries.at(-1)).toMatchObject({ cursor: id });
  await button("Add contact").click();
  await noOverflow();
  await dialog.getByLabel("Email").fill("new@example.com");
  await dialog.getByLabel(/Properties/).fill('{"visits":4}');
  await button("Save contact").click();
  await expect(dialog).toBeHidden();
  expect(changes.at(-1)).toMatchObject({
    action: "upsert",
    contacts: [{ properties: { visits: 4 } }],
  });
  await button(contact.email).click();
  await dialog.getByLabel("Members").click();
  await expect.poll(() => changes.at(-1)?.action).toBe("membership");
  await expect(dialog.getByLabel("Members")).toBeChecked();
  await dialog.getByLabel("Decision").selectOption("pending");
  await dialog.getByLabel("Source").fill("web");
  await dialog.getByLabel("Evidence").fill("signup");
  await button("Record decision").click();
  await expect(dialog.getByLabel(/Private confirmation/)).toHaveValue(`${origin}/confirm`);
  await noOverflow();
  await dialog.getByLabel("Decision").selectOption("subscribed");
  await dialog.getByLabel("Source").fill("web");
  await dialog.getByLabel("Evidence").fill("signup");
  await button("Record decision").click();
  expect(changes.at(-1)).toMatchObject({ action: "consent", status: "pending" });
  await dialog.getByLabel(/explicit consent/).check();
  await button("Record decision").click();
  await expect
    .poll(() => changes.at(-1))
    .toMatchObject({ action: "consent", status: "subscribed" });
  await button("Edit profile").click();
  await dialog.getByLabel("First name").fill("New");
  await button("Save contact").click();
  await expect(button("Edit profile")).toBeVisible();
  expect(changes.at(-1)).toMatchObject({
    action: "upsert",
    contacts: [{ email: contact.email, firstName: "New" }],
  });
  await button("Delete").click();
  await button("Confirm deletion").click();
  await expect(dialog).toBeHidden();
  expect(changes.at(-1)).toMatchObject({ action: "delete", ids: [id] });
  await button("Filters").click();
  await dialog.getByLabel("Field").selectOption("property");
  await dialog.getByLabel("Property key").fill("visits");
  await dialog.getByLabel("Value type").selectOption("number");
  await dialog.getByLabel("Comparison").selectOption("gt");
  await dialog.getByLabel("Value", { exact: true }).fill("3");
  await button("Add group").click();
  await dialog.getByLabel("Combine groups").selectOption("or");
  await noOverflow();
  await button("Preview").click();
  await expect(dialog.getByText("1 matching contacts")).toBeVisible();
  expect(queries.at(-1)).toMatchObject({
    filter: {
      join: "or",
      groups: [
        { conditions: [{ field: "property", op: "gt", value: 3 }] },
        { conditions: [{ field: "status", value: "subscribed" }] },
      ],
    },
  });
  await dialog.getByLabel("Segment name").fill("Visitors");
  await button("Save segment").click();
  await expect(dialog).toBeHidden();
  expect(changes.at(-1)?.action).toBe("segment");
  await button("Import CSV").click();
  await noOverflow();
  await dialog.locator("input").setInputFiles({
    name: "invalid.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("email\ninvalid\nvalid@example.test\nVALID@example.test"),
  });
  await expect(dialog.getByText("1 valid · 2 errors")).toBeVisible();
  const errors = page.waitForEvent("download");
  await button("Download import errors").click();
  expect((await errors).suggestedFilename()).toBe("import-errors.txt");
  await expect(button("Import valid contacts only")).toBeEnabled();
  await dialog.locator("input").setInputFiles({
    name: "test.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "email,status\n" +
        Array.from({ length: 201 }, (_, i) => `a${i}@example.com,subscribed`).join("\n"),
    ),
  });
  await button("Import contacts").click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByRole("status")).toContainText("200 of 201");
  await button("Resume import").click();
  await button("Done").click();
  expect(changes.at(-1)?.requestId).toBeTruthy();
  expect(changes.at(-1)).toEqual(changes.at(-2));
  expect(changes.slice(-3).map((c) => (c.action === "upsert" ? c.contacts.length : 0))).toEqual([
    200, 1, 1,
  ]);
  await button("Export CSV").click();
  const download = page.waitForEvent("download");
  await button("Download CSV").click();
  expect((await download).suggestedFilename()).toBe("contacts.csv");
  await button("Done").click();
  await button("Audiences").click();
  await button("New audience").click();
  await dialog.getByLabel("Name").fill("Beta");
  await button("Save audience").click();
  await expect(dialog).toBeHidden();
  expect(changes.at(-1)).toMatchObject({ action: "audience", name: "Beta" });
  await button("Marketing settings").click();
  await noOverflow();
  await expect(page.getByText(/1 of 500 marketing sends/)).toBeVisible();
  await expect(page.getByLabel("Monthly marketing limit")).toHaveValue("");
  await expect(page.getByLabel(/Capacity reserved/)).toHaveValue("30");
  await page.getByLabel("Monthly marketing limit").fill("150");
  await button("Save settings").click();
  await expect
    .poll(() => changes.at(-1))
    .toMatchObject({ action: "settings", monthlyLimit: 150, reservation: 30 });
  permissions.splice(1);
  await page.reload();
  await expect(button(contact.email)).toBeVisible();
  await expect(button("Add contact")).toHaveCount(0);
  await button("Marketing settings").click();
  await expect(page.getByLabel("Monthly marketing limit")).toBeDisabled();
});
