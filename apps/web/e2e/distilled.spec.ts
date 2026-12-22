import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

// fixtures/runs/distilled.jsonl: a research turn that ended without a deliverable, and the argus/deliverable event
// the bridge's distiller recorded for it. Opened as a saved recording, so no model is involved.
test("a distilled deliverable is labelled as such on the canvas, the Board and in the Inspector", async ({ page }) => {
  const runs = join(import.meta.dirname, "..", process.env.PW_DIR || "test-results", "runs");
  mkdirSync(runs, { recursive: true });
  copyFileSync(join(import.meta.dirname, "../../../fixtures/runs/distilled.jsonl"), join(runs, "distilled.jsonl"));

  await page.goto("/#canvas");
  await page.locator('#runsel option[value="rec:distilled.jsonl"]').waitFor({ state: "attached" });
  await page.locator("#runsel").selectOption("rec:distilled.jsonl");

  const card = page.locator(".node.deliverable");
  await expect(card.locator(".dl-kicker")).toContainText("Research");
  await expect(card.locator(".dl-distilled")).toHaveText("distilled");
  await expect(card.locator(".dl-count")).toHaveText("3 of 3 done");
  await expect(page.locator('[data-id="v:distilled-1-v0"].vis-node.line')).toBeAttached();

  await card.click();
  await expect(page.locator(".facts")).toContainText("Distilled from the answer");

  await page.getByRole("button", { name: "Board" }).click();
  const widget = page.locator(".widget").first();
  await expect(widget.locator(".widget-kind.distilled")).toHaveText("Distilled");
  await expect(widget.locator(".dl-bottom")).toContainText("About $146B in 2026");
});
