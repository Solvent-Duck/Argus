/// <reference lib="dom" />
// Photographs each glance-eval recording's Board: starts a bridge (fake runtime, so nothing calls Claude) over the
// recordings, opens each one in a fresh browser with no history (so no agent counts as seen), and captures the Board
// as it fits a 1440×1000 window (a glance sees what is on screen, not what is below the fold). Each shot is saved at
// full size and at half size, where small text blurs but shapes and colours survive.
// Run with `node scripts/glance/shoot.ts [inputs dir] [shots dir]` after build.ts. Set PW_CHANNEL=chrome to use Chrome.

import { type ChildProcess, execSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Browser, chromium } from "@playwright/test";

const ROOT = resolve(import.meta.dirname, "../..");
const PORT = 8790;
const BASE = `http://localhost:${PORT}`;
export const VIEWPORT = { width: 1440, height: 1000 };

async function waitForBridge(proc: ChildProcess): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw new Error("the bridge exited; is port 8790 free?");
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("the bridge did not start");
}

async function shoot(browser: Browser, name: string, dir: string): Promise<void> {
  const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  const value = `rec:${name}.jsonl`;
  await page.locator(`#runsel option[value="${value}"]`).waitFor({ state: "attached" });
  await page.locator("#runsel").selectOption(value);
  if (!(await page.locator("#board").isVisible())) await page.getByRole("button", { name: /Board/ }).first().click();
  await page.locator("#board .widget").nth(3).waitFor();
  // masonry spans settle after layout, and widgets fade in
  await page.waitForTimeout(1200);
  const full = await page.locator("#board").screenshot();
  writeFileSync(join(dir, `${name}-full.png`), full);
  // half size, scaled by the browser
  const half = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = Math.round(img.width / 2);
    c.height = Math.round(img.height / 2);
    const g = c.getContext("2d");
    if (!g) throw new Error("no canvas");
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/png").split(",")[1] ?? "";
  }, full.toString("base64"));
  writeFileSync(join(dir, `${name}-glance.png`), Buffer.from(half, "base64"));
  await ctx.close();
}

if (import.meta.main) {
  const inputs = resolve(process.argv[2] ?? "eval-results/glance/inputs");
  const shots = resolve(process.argv[3] ?? "eval-results/glance/shots");
  const recordings = join(inputs, "recordings");
  if (!existsSync(recordings)) throw new Error(`no recordings in ${recordings}; run build.ts first`);
  mkdirSync(shots, { recursive: true });
  if (!existsSync(join(ROOT, "apps/web/dist/index.html"))) {
    console.log("building the web app…");
    execSync("npm run build --workspace @argus/web", { cwd: ROOT, stdio: "inherit" });
  }
  const bridge = spawn(
    process.execPath,
    [
      "packages/bridge/src/index.ts",
      "--port",
      String(PORT),
      "--fake",
      "--scenario",
      "fixtures/sessions",
      "--runs-dir",
      recordings,
    ],
    { cwd: ROOT, stdio: "ignore", env: { ...process.env, ARGUS_HOME: join(shots, ".home") } },
  );
  try {
    await waitForBridge(bridge);
    const channel = process.env.PW_CHANNEL;
    const browser = await chromium.launch(channel ? { channel } : {});
    const names = readdirSync(recordings)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => f.replace(/\.jsonl$/, ""))
      .sort();
    for (const name of names) {
      await shoot(browser, name, shots);
      console.log(`shot ${name}`);
    }
    await browser.close();
  } finally {
    bridge.kill();
  }
}
