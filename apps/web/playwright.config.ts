import { defineConfig, devices } from "@playwright/test";

// Serves the production build through the bridge, the same way users run it.
// Locally, PW_CHANNEL=chrome reuses an installed Chrome instead of downloading Playwright's Chromium.
export default defineConfig({
  testDir: "e2e",
  // One bridge has one active session, and starting one steers every open page, so run serially.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: "http://localhost:8788", trace: "on-first-retry" },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, channel: process.env.PW_CHANNEL },
    },
  ],
  webServer: {
    // The fake runtime replays a recorded Agent SDK session, so live flows never call Claude.
    command:
      "npm run build && ARGUS_HOME=./test-results/home node ../../packages/bridge/src/index.ts --port 8788 --fake --speed 8 --scenario ../../fixtures/sessions --runs-dir ./test-results/runs",
    url: "http://localhost:8788/api/health",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
