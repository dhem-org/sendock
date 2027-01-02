import { expect, it } from "vitest";
import { batches, columns, csvRows, parseContacts } from "../../apps/dashboard/src/contacts-csv.js";

it("round-trips quoted contact fields and never imports consent", () => {
  const profile = {
    email: "a@example.com",
    firstName: 'A, "B"\nC',
    lastName: "Δ",
    properties: { visits: 2, flag: false },
    tags: ["alpha", "beta"],
    metadata: { source: "form" },
  };
  const rows = csvRows([
    {
      ...profile,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      status: "subscribed",
    },
  ]);
  expect(parseContacts(`\uFEFF${columns.join(",")}\r\n${rows}`)).toEqual({
    contacts: [profile],
    errors: [],
  });
  expect(parseContacts("email,status\na@example.com,subscribed").contacts).toEqual([
    { email: "a@example.com" },
  ]);
});
it("reports physical lines for bad fields, duplicate contacts and malformed CSV", () => {
  const result = parseContacts(
    'email,firstName,tags\na@example.com,"A\nB",[]\nA@example.com,B,[]\nbad,B,[]\nc@example.com,C,X',
  );
  expect(result.errors).toEqual([
    "Line 4: duplicate email.",
    "Line 5: check email.",
    "Line 6: invalid JSON in tags, properties or metadata.",
  ]);
  expect(() => parseContacts("email,email\na,b")).toThrow(/headers/);
  expect(() => parseContacts('email\n"test')).toThrow(/unclosed/);
});
it("protects spreadsheet cells against formula evaluation", () => {
  const rows = csvRows([
    {
      email: "a@example.com",
      firstName: " \t=1+1",
      lastName: "@x",
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      status: "pending",
    },
  ]);
  expect(rows).toContain(`"' \t=1+1","'@x"`);
});
it("limits batches by count and UTF-8 body size", () => {
  const rows = Array.from({ length: 401 }, (_, i) => ({ email: `e${i}@example.com` }));
  expect([...batches(rows)].map((b) => b.length)).toEqual([200, 200, 1]);
  const large = rows.map((row) => ({ ...row, firstName: "界".repeat(512) }));
  const parts = [...batches(large)];
  expect(parts.flat()).toEqual(large);
  for (const contacts of parts)
    expect(Buffer.byteLength(JSON.stringify({ action: "upsert", contacts }))).toBeLessThan(
      256 * 1024,
    );
});
