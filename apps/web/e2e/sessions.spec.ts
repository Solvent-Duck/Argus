import { expect, type Page, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

// Sessions on the fake runtime, which replays fixtures/sessions/question-multiturn.jsonl (two recorded turns).

test.afterEach(async ({ request }) => endActiveSession(request));

async function firstTurn(page: Page, prompt: string) {
  await page.goto("/#canvas");
  await page.getByLabel("Question").fill(prompt);
  await page.getByRole("button", { name: "Ask" }).click();
  const card = page.locator(".control.question.pending");
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.getByRole("button", { name: /Bear/ }).click();
  await card.getByRole("button", { name: "Answer" }).click();
  await expect(page.locator(".msg-answer").first()).toContainText("2027", { timeout: 15_000 });
  await expect(page.locator(".chatmeta")).toContainText("ready");
}

const row = (page: Page, id: string) => page.locator(`.session[data-session="${id}"]`);

test("rename, resume where it left off, fork, and delete a session", async ({ page }) => {
  const stamp = Date.now().toString(36);
  await firstTurn(page, `Brent forecast ${stamp}?`);

  // rename and tag it
  await page.getByRole("button", { name: "Sessions" }).click();
  const id =
    (await page.locator(".session", { hasText: `Brent forecast ${stamp}` }).getAttribute("data-session")) ?? "";
  const mine = row(page, id);
  await mine.getByRole("button", { name: "Rename" }).click();
  await mine.getByLabel("Session name").fill(`Brent ${stamp}`);
  await mine.getByLabel("Tags, separated by commas").fill("oil, eia");
  await mine.getByRole("button", { name: "Save" }).click();
  const renamed = row(page, id);
  await expect(renamed.locator(".session-title")).toHaveText(`Brent ${stamp}`);
  await expect(renamed.locator(".session-tags")).toHaveText("oileia");
  await expect(renamed.locator(".session-live")).toHaveText("open here");

  // its recording downloads as a file
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    renamed.getByRole("link", { name: "Download" }).click(),
  ]);
  expect(file.suggestedFilename()).toBe(`${id}.jsonl`);

  // end it, then resume it: the thread comes back and the next message is its second turn
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page.locator(".msg-answer")).toHaveCount(0);
  await page.getByRole("button", { name: "Sessions" }).click();
  await row(page, id).getByRole("button", { name: "Resume" }).click();
  await expect(page.locator(".msg-answer")).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator(".msg-marker")).toHaveText("Resumed");
  await page.getByLabel("Question").fill("Now say it in one sentence.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".msg-answer")).toHaveCount(2, { timeout: 15_000 });
  await expect(page.locator(".turnhead")).toHaveCount(2);

  // fork it: a new session with the same history
  await page.getByRole("button", { name: "Sessions" }).click();
  await row(page, id).getByRole("button", { name: "Fork" }).click();
  await expect(page.locator(".msg-marker").last()).toContainText("Forked from");
  await expect(page.locator(".msg-answer")).toHaveCount(2);
  await page.getByRole("button", { name: "Sessions" }).click();
  await expect(page.locator(".session.current .session-facts")).toContainText("fork");

  // delete the original, after confirming
  page.once("dialog", (d) => void d.accept());
  await row(page, id).getByRole("button", { name: "Delete" }).click();
  await expect(row(page, id)).toHaveCount(0);
  await expect(page.locator(".session.current")).toHaveCount(1);
});

test("zooming out drops card text to labels, then to coloured blocks", async ({ page }) => {
  // without the animation each press lands at once, so the level of detail read after it is the one it led to
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/#canvas");
  await page.locator("#runsel").selectOption("sample");
  const vp = page.locator("#viewport");
  const zoomOut = page.getByRole("button", { name: "Zoom out" });
  const zoomIn = page.getByRole("button", { name: "Zoom in" });
  // the run is framed once it has loaded, which can come after the zoom is read: zoom in until it stays
  const count = page.locator(".fold .sub").first();
  await expect(count).toBeAttached();
  await expect(async () => {
    if ((await vp.getAttribute("data-lod")) !== "full") await zoomIn.click();
    await expect(vp).toHaveAttribute("data-lod", "full", { timeout: 200 });
    await expect(count).toBeVisible({ timeout: 200 });
  }).toPass();
  for (let i = 0; i < 12 && (await vp.getAttribute("data-lod")) !== "block"; i++) await zoomOut.click();
  await expect(vp).toHaveAttribute("data-lod", "block");
  await expect(count).toBeHidden();
  for (let i = 0; i < 12 && (await vp.getAttribute("data-lod")) !== "pill"; i++) await zoomOut.click();
  await expect(vp).toHaveAttribute("data-lod", "pill");
});
