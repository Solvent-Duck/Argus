import { expect, test } from "@playwright/test";

test("opens on the finished sample run", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".goal .ask")).toContainText("oil and gas");
  await expect(page.locator(".node.query").first()).toBeVisible();
  await expect(page.locator(".node.artifact").first()).toBeVisible();
  await expect(page.locator(".msg-answer")).toBeVisible();
  await expect(page.getByRole("button", { name: "Replay this run" })).toBeVisible();
});

test("hovering a cited sentence lights up its sources", async ({ page }) => {
  await page.goto("/");
  await page.locator(".sent.linked").first().hover();
  await expect(page.locator(".scene.hl-on")).toHaveCount(1); // zero-size container, so not "visible"
  await expect(page.locator(".node.source.hl").first()).toBeVisible();
});

test("replays from the start and scrubs", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Replay this run" }).click();
  await expect(page.getByRole("button", { name: /Pause/ })).toBeVisible();
  const track = page.getByRole("slider", { name: "Replay position" });
  await track.focus();
  await page.keyboard.press("Home");
  await expect(page.locator(".node.source")).toHaveCount(0);
  await page.keyboard.press("End");
  await expect(page.locator(".node.source").first()).toBeVisible();
});

test("zoom controls take the camera off follow", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Following" })).toBeVisible();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.getByRole("button", { name: "Fit" })).toBeVisible();
  await page.keyboard.press("Shift+Digit1");
  await expect(page.getByRole("button", { name: "Following" })).toBeVisible();
});
