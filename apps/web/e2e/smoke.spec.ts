import { expect, test } from "@playwright/test";
import { openSample } from "./helpers.ts";

test("opens on the finished sample run", async ({ page }) => {
  await openSample(page);
  await expect(page.locator(".turnhead .turntext")).toContainText("oil and gas");
  await expect(page.locator(".node.query").first()).toBeVisible();
  await expect(page.locator(".node.artifact").first()).toBeVisible();
  await expect(page.locator(".msg-answer")).toBeVisible();
  await expect(page.getByRole("button", { name: "Replay this run" })).toBeVisible();
});

test("opens on the Board, home, and each agent opens into its canvas", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#board")).toBeVisible();
  await expect(page.getByRole("group", { name: "View" })).toHaveCount(0);
  await page.locator("#runsel").selectOption("sample");

  await page.locator(".widget .widget-open").first().click();
  await expect(page.locator("#viewport")).toBeVisible();
  await expect(page).toHaveURL(/#canvas$/);
  await expect(page.getByRole("button", { name: /^Board/ })).toBeVisible();

  // Back in the browser and the Board button both go home
  await page.goBack();
  await expect(page.locator("#board")).toBeVisible();
  await page.goForward();
  await expect(page.locator("#viewport")).toBeVisible();
  await page.getByRole("button", { name: "Glance", exact: true }).click();
  await expect(page).toHaveURL(/#glance$/);
  await page.getByRole("button", { name: /^Board/ }).click();
  await expect(page.locator("#board")).toBeVisible();
  await expect(page).not.toHaveURL(/#/);
});

test("shows the visuals the agent presented, with a tooltip on hover", async ({ page }) => {
  await openSample(page);
  await expect(page.locator(".node.vis-node")).toHaveCount(4);
  await expect(page.locator(".vis-trace.untraced")).toHaveCount(0); // every sample visual cites a source
  await page.locator(".vis.bar .hit").nth(1).hover();
  await expect(page.locator(".viz-tip")).toContainText("2026");
  await expect(page.locator(".viz-tip")).toContainText("96");
});

test("hovering a cited sentence lights up its sources", async ({ page }) => {
  await openSample(page);
  await page.locator(".sent.linked").first().hover();
  await expect(page.locator(".scene.hl-on")).toHaveCount(1); // zero-size container, so not "visible"
  await expect(page.locator(".node.source.hl").first()).toBeVisible();
});

test("replays from the start and scrubs", async ({ page }) => {
  await openSample(page);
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
  await openSample(page);
  await expect(page.getByRole("button", { name: "Following" })).toBeVisible();
  await page.getByRole("button", { name: "Zoom in" }).click();
  const follow = page.getByRole("button", { name: "Follow", exact: true });
  await expect(follow).toBeVisible();
  // the whole run is a look, not a way of following it
  await page.getByRole("button", { name: "Whole run" }).click();
  await follow.click();
  await expect(page.getByRole("button", { name: "Following" })).toBeVisible();
});

test("clicking a card opens the inspector with its raw input and result", async ({ page }) => {
  await openSample(page);
  await page.getByRole("button", { name: "Key" }).click(); // the legend overlaps the lower-left cards
  await page.locator(".node.query").first().click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText("WebSearch");
  await expect(inspector.locator("pre").first()).toContainText('"query"');
  await page.keyboard.press("Escape");
  await expect(inspector).toBeHidden();
});

test("multi-turn sessions stack one band per turn", async ({ page }) => {
  await openSample(page);
  await page.getByRole("combobox", { name: "Run" }).selectOption("synthetic");
  await expect(page.locator(".node.turnhead").first()).toBeVisible();
  await expect(page.locator(".node.call.k-agent").first()).toBeAttached();
});
