import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

// fixtures/runs/produces.jsonl is a saved recording whose toolkit maps integration results onto the Board with
// `produces`. It is opened read-only from the bridge's runs folder, which replays its toolkit with it.
test("integration results fill the deliverable through the toolkit's produces mappings", async ({ page }) => {
  const runs = join(import.meta.dirname, "..", process.env.PW_DIR || "test-results", "runs");
  mkdirSync(runs, { recursive: true });
  copyFileSync(join(import.meta.dirname, "../../../fixtures/runs/produces.jsonl"), join(runs, "produces.jsonl"));

  await page.goto("/#canvas");
  await page.locator('#runsel option[value="rec:produces.jsonl"]').waitFor({ state: "attached" });
  await page.locator("#runsel").selectOption("rec:produces.jsonl");

  // two CRM searches gather into one shortlist; a sheet becomes a chart; tracker issues become findings; a draft an envelope
  const shortlist = page.locator('[data-id="v:crm-shortlist"]');
  await expect(shortlist).toContainText("Harbor Behavioral");
  await expect(shortlist).toContainText("Pinecrest Recovery");
  await expect(page.locator('[data-id="v:sheet-revenue"].vis-node.bar')).toBeAttached();
  await expect(page.locator('[data-id="v:dd-issues"]')).toContainText("Two clinics lack current licenses");
  await expect(page.locator('[data-id="v:draft-81"]')).toContainText("Intro call next week?");
  // the call card says where its result went instead of showing raw JSON
  await expect(page.locator(".node.call").filter({ hasText: "Sheets · A2:B5" })).toContainText(
    "On the Board: Target revenue by state",
  );

  // all four sit in the deliverable the agent began
  await expect(page.locator(".node.deliverable .dl-kicker")).toHaveText("Sourcing");
});
