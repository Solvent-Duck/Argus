import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

// The bridge's fake runtime picks a recording by name from the first message:
//   permission-queue: Write allowed, a second Write denied, and a follow-up recorded as turn 2
//   plan-approve: plan mode, ExitPlanMode approved with auto-accepted edits

// leave no session running, or it would steer the next test's page
test.afterEach(async ({ request }) => endActiveSession(request));

test("permission prompts: allow one write, deny another with a reason, queue a follow-up", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByLabel("Question").fill("permission-queue: write some notes");
  await page.getByRole("button", { name: "Ask" }).click();

  const first = page.locator(".control.permission.pending").first();
  await expect(first).toBeVisible({ timeout: 15_000 });
  await expect(first).toContainText("Write notes.md");
  await expect(page.locator(".waiting-banner")).toBeVisible();
  await expect(page.locator(".node.call.gate")).toHaveCount(1);

  // queue a follow-up while Claude is busy
  await page.getByLabel("Question").fill("Afterwards, tell me what you created.");
  await page.getByRole("button", { name: "Queue" }).click();
  await expect(page.locator(".msg-user.queued")).toContainText("Afterwards");

  await first.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator(".control.permission .control-outcome").first()).toHaveText("Allowed");

  const second = page.locator(".control.permission.pending").first();
  await expect(second).toContainText("draft.md", { timeout: 15_000 });
  await second.getByRole("button", { name: "Deny…" }).click();
  await second.getByLabel("Reason for denying").fill("One file is enough.");
  await second.getByRole("button", { name: "Deny", exact: true }).click();
  await expect(page.locator(".control-outcome", { hasText: "Denied" }).first()).toBeVisible();

  // the agent retries once in the recording; deny again
  const third = page.locator(".control.permission.pending").first();
  await expect(third).toBeVisible({ timeout: 15_000 });
  await third.getByRole("button", { name: "Deny…" }).click();
  await third.getByRole("button", { name: "Deny", exact: true }).click();

  // the queued message goes out as the next turn once the first one ends
  await expect(page.locator(".msg-user.queued")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator(".msg-user", { hasText: "Afterwards" })).toBeVisible();
  await expect(page.locator(".msg-answer")).toHaveCount(2, { timeout: 15_000 });
  await expect(page.locator(".node.call.k-effect.perm-denied").first()).toBeAttached();
});

test("plan approval: render the plan, approve with auto-accepted edits", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByLabel("Permission mode").selectOption("plan");
  await page.getByLabel("Question").fill("plan-approve: add a changelog");
  await page.getByRole("button", { name: "Ask" }).click();

  const card = page.locator(".control.plan.pending");
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator(".md")).toContainText("CHANGELOG");
  await card.getByRole("button", { name: "Approve, auto-accept edits" }).click();
  await expect(page.locator(".control.plan .control-outcome")).toHaveText("Approved, edits auto-accepted");
  await expect(page.getByLabel("Permission mode")).toHaveValue("acceptEdits");
  await expect(page.locator(".msg-answer")).toContainText("CHANGELOG", { timeout: 15_000 });
});

test("send now stops the current turn and goes first", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByLabel("Question").fill("Pick a color");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.locator(".control.question.pending")).toBeVisible({ timeout: 15_000 });
  await page.getByLabel("Question").fill("Actually, skip that.");
  await page.getByRole("button", { name: "Send now" }).click();
  await expect(page.locator(".control.question .control-outcome")).toHaveText("Withdrawn");
  await expect(page.locator(".msg-user", { hasText: "Actually, skip that." })).toBeVisible({ timeout: 15_000 });
});
