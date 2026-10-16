import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

const file = (name: string) => new URL(`./files/${name}`, import.meta.url).pathname;

test.afterEach(async ({ request }) => endActiveSession(request));

test("attach files, send them with a question, and see them in chat and on the canvas", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByLabel("Choose files to attach").setInputFiles([file("revenue.csv"), file("red-square.png")]);
  const chips = page.locator(".composer-files .att-chip");
  await expect(chips).toHaveCount(2);
  await expect(chips.filter({ hasText: "uploading" })).toHaveCount(0);
  await expect(chips.first()).toContainText("revenue.csv");

  // a file the bridge does not accept is refused with a message, and nothing is attached
  await page.getByLabel("Choose files to attach").setInputFiles([file("tool.exe")]);
  await expect(page.getByRole("alert")).toContainText("can't attach .exe");
  await expect(chips).toHaveCount(2);

  await page.getByLabel("Question").fill("What is in these files?");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.locator(".composer-files")).toHaveCount(0);
  const bubble = page.locator(".msg-user").first();
  await expect(bubble.locator(".att-chip")).toHaveCount(2);
  await expect(bubble.locator(".att-chip img")).toHaveCount(1);
  await expect(page.locator(".node.attachment")).toHaveCount(2);
  await expect(page.locator(".node.attachment .att-thumb")).toHaveCount(1);
});

test("removing an attachment before sending drops it", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByLabel("Choose files to attach").setInputFiles([file("revenue.csv")]);
  await expect(page.locator(".composer-files .att-chip")).toHaveCount(1);
  await page.getByRole("button", { name: "Remove revenue.csv" }).click();
  await expect(page.locator(".composer-files")).toHaveCount(0);
});
