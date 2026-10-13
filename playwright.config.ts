import { defineConfig } from "@playwright/test";
import { E2E_PORT } from "./tests/setup/env";

// AC-01..AC-21 end to end. Uses the installed Google Chrome (no browser download).
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  globalSetup: "./tests/e2e/global-setup.ts",
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${E2E_PORT}`,
    channel: "chrome",
    headless: true,
    trace: "retain-on-failure",
  },
  outputDir: "test-results",
});
