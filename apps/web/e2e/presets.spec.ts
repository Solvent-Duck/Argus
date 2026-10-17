import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

test.afterEach(async ({ request }) => endActiveSession(request));

// presets-setup (hand-built, see scripts/make-presets-fixture.ts): turn 1 saves a team preset after the user
// approves it on its review card; the fake runtime saves it for real, so the bridge streams it as argus/presets.
// Turn 2 begins a task with it.
test("/setup saves a team preset after review, and a task then uses it", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByLabel("Question").fill("presets-setup: add a preset for our IC memos");
  await page.getByRole("button", { name: "Ask" }).click();

  const perm = page.locator(".control.permission.pending");
  await expect(perm).toBeVisible({ timeout: 15_000 });
  await expect(perm).toContainText("Save the team's task presets");
  const item = perm.locator(".preset-review li");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText("IC memo");
  await expect(item).toContainText("Steps: Thesis → Market → Returns → Risks → Ask");
  await expect(item).toContainText("Returns (lead) · bar");
  await perm.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator(".msg-answer")).toHaveCount(1, { timeout: 15_000 });

  await page.getByLabel("Question").fill("Start the IC memo for Acme Health");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".msg-answer")).toHaveCount(2, { timeout: 15_000 });

  // the task takes the team preset's outline and name
  const card = page.locator(".node.deliverable");
  await expect(card.locator(".dl-kicker")).toHaveText("IC memo");
  await expect(card.locator(".dl-count")).toHaveText("1 of 5 done");
});
