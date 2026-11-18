import { defineConfig, devices } from "@playwright/test";
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

const baseURL = "http://127.0.0.1:3110";
const localPreviewTest = process.env.E2E_LOCAL_MODE === "true";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run dev:e2e",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      LOCAL_MODE: localPreviewTest ? "true" : "false",
      NEXT_DIST_DIR: localPreviewTest ? ".next-e2e-local" : ".next-e2e",
      ...(localPreviewTest ? { APP_URL: baseURL } : {}),
    },
  },
});
