import { defineConfig } from "@playwright/test";

/**
 * Browser tests against a running NocoBase with this plugin (see scripts/e2e-app.sh).
 * The flow is one serial story on a fresh database, so a single worker runs it.
 */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:13000",
    viewport: { width: 1400, height: 900 },
    // Documentation screenshots are taken at twice the pixels, for sharp text.
    deviceScaleFactor: process.env.E2E_SCREENSHOTS ? 2 : 1,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "off",
    screenshot: "only-on-failure",
    launchOptions: process.env.E2E_CHROMIUM_PATH
      ? { executablePath: process.env.E2E_CHROMIUM_PATH }
      : {},
  },
});
