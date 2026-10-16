import { expect, test } from "@playwright/test";

// Pans across the 1.3k-event stress-test run at 100% zoom and checks frame times.
// Timing on shared CI runners is too noisy to gate on, so this runs locally only.
test.skip(!!process.env.CI, "frame timing is not reliable on CI runners");

test("pans a 1.3k-event session smoothly", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByRole("combobox", { name: "Run" }).selectOption("synthetic");
  await expect(page.locator(".node.call").first()).toBeVisible();
  await page.keyboard.press("Shift+Digit0"); // 100%
  await page.waitForTimeout(400);

  const stats = await page.evaluate(async () => {
    const vp = document.querySelector("#viewport") as HTMLElement;
    const times: number[] = [];
    let last = performance.now();
    await new Promise<void>((done) => {
      let n = 0;
      const frame = (now: number) => {
        times.push(now - last);
        last = now;
        vp.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 30, deltaX: n % 40 < 20 ? 6 : -6, bubbles: true, cancelable: true }),
        );
        if (++n < 180) requestAnimationFrame(frame);
        else done();
      };
      requestAnimationFrame(frame);
    });
    const s = times.slice(5).sort((a, b) => a - b);
    return {
      p50: s[Math.floor(s.length / 2)] ?? 0,
      p95: s[Math.floor(s.length * 0.95)] ?? 0,
      mounted: document.querySelectorAll("#nodes .node").length,
    };
  });
  console.log(
    `pan frame times: p50 ${stats.p50.toFixed(1)}ms, p95 ${stats.p95.toFixed(1)}ms, ${stats.mounted} nodes mounted`,
  );
  expect(stats.p50).toBeLessThan(20); // 60 fps is 16.7ms; allow headroom for headless timer jitter
  expect(stats.p95).toBeLessThan(34);
  expect(stats.mounted).toBeLessThan(600); // culling keeps the DOM small
});
