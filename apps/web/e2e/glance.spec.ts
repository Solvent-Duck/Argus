import { expect, test } from "@playwright/test";
import { endActiveSession, openSample } from "./helpers.ts";

test.afterEach(async ({ request }) => endActiveSession(request));

test("Glance shows the sample run one step at a time and toggles back to the canvas", async ({ page }) => {
  await openSample(page);
  await expect(page.locator("#viewport")).toBeVisible();

  await page.getByRole("button", { name: "Glance", exact: true }).click();
  await expect(page.locator("#viewport")).toHaveCount(0);
  const stage = page.locator("#glance .stage");
  await expect(stage).toHaveAttribute("data-stage", "answer");
  await expect(stage.locator(".stage-title")).toHaveText("Answer");

  // look back through the steps, then return to the latest
  await page.locator(".rail-dot").first().click();
  await expect(stage.locator(".stage-title")).toHaveText(/^Searched \d+ sources$/);
  await page.keyboard.press("ArrowRight");
  await expect(stage.locator(".stage-title")).toHaveText(/^Read \d+ sources$/);
  await page.getByRole("button", { name: "Latest" }).click();
  await expect(stage).toHaveAttribute("data-stage", "answer");

  // the choice is remembered
  await page.reload();
  await page.locator("#runsel").selectOption("sample");
  await expect(page.locator("#glance")).toBeVisible();
  await page.getByRole("button", { name: "Canvas", exact: true }).click();
  await expect(page.locator("#viewport")).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Glance is the default and a question can be answered from it", async ({ page }) => {
    await page.goto("/#glance");
    await expect(page.locator("#glance")).toBeVisible();

    await page.getByLabel("Question").fill("What is the 2027 Brent forecast?");
    await page.getByRole("button", { name: "Ask" }).click();

    const step = page.locator('#glance .stage[data-stage="control"]');
    await expect(step).toBeVisible({ timeout: 15_000 });
    await expect(step.locator(".stage-title")).toHaveText("Has a question for you");
    const card = step.locator(".control.question.pending");
    await card.getByRole("button", { name: /Bear/ }).click();
    await card.getByRole("button", { name: "Answer" }).click();

    await expect(page.locator('#glance .stage[data-stage="answer"]')).toBeVisible({ timeout: 15_000 });
  });

  test("the chat is a bottom sheet: a peek and the composer, opened on demand", async ({ page }) => {
    await page.goto("/#glance");
    await page.locator("#runsel").selectOption("sample");
    const chat = page.locator("#chat");
    await expect(chat).toHaveAttribute("data-sheet", "closed");
    await expect(page.locator("#log")).toBeHidden();
    await expect(page.getByLabel("Question")).toBeVisible();

    const peek = page.locator(".sheet-peek");
    await expect(peek).toContainText("Energy has been");
    await peek.click();
    await expect(chat).toHaveAttribute("data-sheet", "open");
    await expect(page.locator(".msg-answer")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(chat).toHaveAttribute("data-sheet", "closed");
    await page.getByRole("button", { name: "Expand the chat" }).click();
    await expect(chat).toHaveAttribute("data-sheet", "open");
    await page.locator(".sheet-backdrop").click({ position: { x: 20, y: 20 } });
    await expect(chat).toHaveAttribute("data-sheet", "closed");
  });

  test("visuals are a row you swipe through, without changing the step", async ({ page }) => {
    await page.goto("/#glance");
    await page.locator("#runsel").selectOption("sample");
    await page.locator(".rail-dot.results").click();
    const stage = page.locator("#glance .stage");
    await expect(stage).toHaveAttribute("data-stage", "results");

    const row = stage.locator(".stage-visuals");
    const count = stage.locator(".vis-count");
    const n = await row.locator(".fitvis").count();
    expect(n).toBeGreaterThan(1);
    await expect(count).toHaveText(`1 / ${n}`);

    // one visual per screen width
    const [rowW, firstW] = await row.evaluate((el) => [
      el.clientWidth,
      (el.firstElementChild as HTMLElement).offsetWidth,
    ]);
    expect(Math.abs(rowW - firstW)).toBeLessThan(2);

    await row.evaluate((el) => {
      el.scrollLeft = el.clientWidth + 16;
    });
    await expect(count).toHaveText(`2 / ${n}`);
    await stage.getByRole("button", { name: new RegExp(`^Show visual ${n} of ${n}`) }).click();
    await expect(count).toHaveText(`${n} / ${n}`);
    await expect(stage).toHaveAttribute("data-stage", "results");
  });
});
