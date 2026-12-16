import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests with real processes: the MCP server over stdio (the agent side) and the
 * approval web page (the human side), sharing one temporary data folder per test.
 *
 * Set PW_CHANNEL=chrome to use an installed Google Chrome instead of Playwright's Chromium.
 */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}),
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
