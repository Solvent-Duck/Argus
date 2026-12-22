import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

test.afterEach(async ({ request }) => endActiveSession(request));

// The fake runtime replays fixtures/sessions/marks.jsonl (picked by name from the prompt): one present_view per
// phase-4 mark, each left to the chooser, and two views that say what they wanted in `unmet`.
test("the chooser draws points, a waterfall, a funnel, a timeline and small multiples", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByLabel("Question").fill("marks: review the portfolio's Q3 in charts");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.locator(".msg-answer")).toBeVisible({ timeout: 20_000 });

  await expect(page.locator(".node.vis-node.point .vis-dot")).toHaveCount(6);
  await expect(page.locator(".node.vis-node.waterfall .wf-bar")).toHaveCount(5);
  await expect(page.locator(".node.vis-node.waterfall .wf-bar.down")).toHaveCount(1);
  await expect(page.locator(".node.vis-node.funnel .fn-bar")).toHaveCount(4);
  await expect(page.locator(".node.vis-node.timeline li")).toHaveCount(4);
  await expect(page.locator(".node.vis-node.timeline li.emph")).toContainText("Close");
  await expect(page.locator(".node.vis-node.facet .panel")).toHaveCount(7);

  // an unmet intent shows in the Inspector, beside what was drawn instead (the key is put away: it opens over the
  // corner of the canvas, where this card can be)
  await page.getByRole("button", { name: "Key" }).click();
  await expect(page.locator("#legend")).toHaveCount(0);
  await page.getByRole("button", { name: "Whole run" }).click();
  await page.locator('[data-id="v:fund-flows"]').click();
  await expect(page.locator(".facts")).toContainText("wanted a Sankey");
});
