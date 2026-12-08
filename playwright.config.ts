import { defineConfig, devices } from "@playwright/test";


declare const process: { env: Record<string, string | undefined> };
// `ICS_CHROMIUM_PATH` lets an environment without the downloaded Playwright browser use a system
// Chromium. CI installs the managed one with `playwright install --with-deps chromium`.
const executablePath = process.env.ICS_CHROMIUM_PATH;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://localhost:4173",
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
    launchOptions: {
      ...(executablePath ? { executablePath } : {}),
      args: executablePath ? ["--no-sandbox"] : [],
    },
  },
  projects: [{ name: "chromium" }],
  webServer: [
    {
      command: "corepack pnpm build:interactions && corepack pnpm --filter interactions-demo preview",
      url: "http://localhost:4173",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: "corepack pnpm build:animation && corepack pnpm --filter animation-demo preview",
      url: "http://localhost:4174",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: "corepack pnpm build:storage && corepack pnpm --filter storage-demo preview",
      url: "http://localhost:4175",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: "corepack pnpm build:audio && corepack pnpm --filter audio-demo preview",
      url: "http://localhost:4176",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
