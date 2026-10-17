import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

test.afterEach(async ({ request }) => endActiveSession(request));

// The fake runtime replays fixtures/sessions/deliverable.jsonl (picked by name from the prompt): a diligence run that
// declares a deliverable, marks its steps, and presents a line, a status heatmap and a findings table with
// present_view.
test("a deliverable fills in on the canvas and leads the agent's Board widget", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByLabel("Question").fill("deliverable: run first-pass diligence on Acme Health. Go or no-go for IC?");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.locator(".msg-answer")).toBeVisible({ timeout: 20_000 });

  // the canvas: the deliverable card, and each view drawn with the mark the chooser picked
  const card = page.locator(".node.deliverable");
  await expect(card.locator(".dl-kicker")).toHaveText("Diligence");
  await expect(card.locator(".dl-title")).toHaveText("Acme Health diligence");
  await expect(card.locator(".dl-verdict")).toHaveText("Hold");
  await expect(card.locator(".dl-count")).toHaveText("3 of 5 done · 1 blocked");
  await expect(card.locator(".dl-steps li.s-blocked")).toContainText("Regulatory");
  await expect(page.locator(".node.vis-node.line .vis-line")).toHaveCount(1);
  await expect(page.locator(".node.vis-node.heatmap .hm-cell")).toHaveCount(12);
  await expect(page.locator(".node.vis-node.heatmap .hm-emph")).toHaveCount(1);
  await expect(page.locator(".node.vis-node.table .tr:not(.th)")).toHaveCount(3);

  // the Board, after you have watched it finish: a small widget with the bottom line, progress and its lead view
  await page.getByRole("button", { name: "Board" }).click();
  const widget = page.locator('.widget[data-agent="claude"]');
  await expect(widget).toHaveClass(/\bidle\b/);
  await expect(widget.locator(".dl-bottom")).toContainText("Hold: growth is real");
  await expect(widget.locator(".dl-segs i")).toHaveCount(5);
  await expect(widget.locator(".widget-visual .vis.heatmap")).toBeVisible();
});
