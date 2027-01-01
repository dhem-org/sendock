import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";
export default defineConfig({
  testDir: "tests/browser",
  projects: [{ name: "express" }, { name: "static" }],
  workers: 1,
  timeout: 120000,
  expect: { timeout: 10000 },
  outputDir: join(tmpdir(), `sendock-playwright-${process.pid}`),
  use: {
    browserName: "chromium",
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
    trace: "off",
    screenshot: "off",
    video: "off",
    actionTimeout: 10000,
  },
});
