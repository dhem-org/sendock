import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { expect, it } from "vitest";
import { standalone } from "../../packages/dashboard-auth/src/index.js";

it.each([
  ["https://api.domain.test", "https://ui.different.test"],
  ["https://one.github.io", "https://two.github.io"],
  ["http://127.0.0.1:3000", "http://localhost:5173"],
  ["https://localhost", "http://localhost"],
])("rejects incompatible SameSite cookie origins (%s, %s)", (apiOrigin, uiOrigin) => {
  expect(() =>
    standalone({
      pool: {} as Pool,
      secret: randomBytes(32).toString("hex"),
      apiOrigin,
      uiOrigin,
      registration: "invite",
      canRegister: async () => false,
      mail: async () => {},
    }),
  ).toThrow(/Same-site/);
});
