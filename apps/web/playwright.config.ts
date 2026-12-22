import { defineConfig, devices } from "@playwright/test";

// Serves the production build through the bridge, the same way users run it.
// Locally, PW_CHANNEL=chrome reuses an installed Chrome instead of downloading Playwright's Chromium.
// To run the suite in parts at once, build first, then give each its own port and folder:
//   PW_BUILT=1 PW_PORT=8788 PW_DIR=test-results/a npx playwright test --shard 1/2
const port = Number(process.env.PW_PORT) || 8788;
const dir = process.env.PW_DIR || "test-results";
export default defineConfig({
  testDir: "e2e",
  // emptied before a run, with the bridge's recordings and library in it, so each run starts from nothing
  outputDir: dir,
  // One bridge has one active session, and starting one steers every open page, so run serially.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: `http://localhost:${port}`, trace: "on-first-retry" },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, channel: process.env.PW_CHANNEL },
    },
  ],
  webServer: {
    // The fake runtime replays a recorded Agent SDK session, so live flows never call Claude.
    command: `${process.env.PW_BUILT ? "" : "npm run build && "}ARGUS_HOME=./${dir}/home node ../../packages/bridge/src/index.ts --port ${port} --fake --speed 8 --scenario ../../fixtures/sessions --runs-dir ./${dir}/runs`,
    url: `http://localhost:${port}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
