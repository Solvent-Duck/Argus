import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

test.afterEach(async ({ request }) => endActiveSession(request));

// Drives a live session against the bridge's fake runtime, which replays
// fixtures/sessions/question-multiturn.jsonl: a web search, a question, then a follow-up turn.

test("a live session asks a question, takes the answer, then a follow-up", async ({ page }) => {
  await page.goto("/#canvas");
  await expect(page.locator(".chatmeta")).toContainText("fake runtime");

  await page.getByLabel("Question").fill("What is the 2027 Brent forecast?");
  await page.getByRole("button", { name: "Ask" }).click();

  await expect(page.locator("#runsel")).toHaveValue("live");
  await expect(page.locator(".msg-user").first()).toHaveText("What is the 2027 Brent forecast?");

  // the recorded AskUserQuestion comes back to the UI as a question card
  const card = page.locator(".control.question.pending");
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".chatmeta")).toContainText("waiting on you");
  // the agent's cursor says it is waiting on you
  const cursor = page.locator(".cursor");
  await expect(cursor).toHaveAttribute("data-status", "waiting");
  await expect(cursor).toContainText("Waiting for you");
  await card.getByRole("button", { name: /Bear/ }).click();
  await card.getByRole("button", { name: "Answer" }).click();
  await expect(page.locator(".control.question .control-outcome")).toContainText("Answered: Bear");

  await expect(page.locator(".msg-answer").first()).toContainText("2027", { timeout: 15_000 });
  await expect(page.locator(".chatmeta")).toContainText("ready");
  await expect(cursor).toHaveAttribute("data-status", "done");

  // follow-up continues the same session
  await page.getByLabel("Question").fill("Now say it in one sentence.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".msg-answer")).toHaveCount(2, { timeout: 15_000 });

  // a new chat ends it and clears the thread for a fresh session
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page.getByRole("button", { name: "Ask" })).toBeVisible();
  await expect(page.locator(".msg-answer")).toHaveCount(0);
});

test("stop interrupts a pending question", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByLabel("Question").fill("Ask me something");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.locator(".control.question.pending")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Stop the agent" }).click();
  await expect(page.locator(".control.question .control-outcome")).toHaveText("Withdrawn");
  await expect(page.locator(".chatmeta")).toContainText("ready");
  await page.getByRole("button", { name: "New chat" }).click();
});
