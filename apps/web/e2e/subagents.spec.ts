import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

// subagents (hand-built, see scripts/make-subagent-fixture.ts): an Explore sub-agent that searches, reads and starts
// a nested sub-agent, then a background sub-agent that keeps working until it finishes or is stopped.

test.afterEach(async ({ request }) => endActiveSession(request));

const frame = (page: import("@playwright/test").Page, id: string) =>
  page.locator(`.node.call.frame[data-id="w:${id}"]`);

test("sub-agents draw as frames holding their work; nested ones collapse; a background one can be stopped", async ({
  page,
}) => {
  await page.goto("/#canvas");
  await page.getByLabel("Question").fill("subagents: who supplies EV batteries, and where are cobalt prices heading?");
  await page.getByRole("button", { name: "Ask" }).click();

  // the background sub-agent is running: stop it from its frame
  const bg = frame(page, "toolu_agent_bg");
  await expect(bg).toHaveClass(/task-running/, { timeout: 15_000 });
  await expect(bg.locator(".tag.bg")).toHaveText("background");
  // the camera follows the work, so click without waiting for the frame to settle
  await bg.getByRole("button", { name: "Stop" }).dispatchEvent("click");
  await expect(bg).toHaveClass(/task-stopped/);
  await expect(bg.locator(".tag.task")).toHaveText("stopped");
  await expect(page.locator(".msg-answer")).toBeVisible({ timeout: 15_000 });

  // the Explore frame holds its search and its nested sub-agent, which finished and starts collapsed
  const explore = frame(page, "toolu_agent_explore");
  await expect(explore).toHaveClass(/task-completed/);
  await expect(explore.locator(".frame-stats")).toContainText("4 tool uses");
  const nested = frame(page, "toolu_agent_nested");
  await expect(nested).toHaveClass(/collapsed/);
  const exploreBox = await explore.boundingBox();
  const searchBox = await page.locator('.node.query[data-id="q:toolu_s1"]').boundingBox();
  expect(searchBox && exploreBox && searchBox.y > exploreBox.y && searchBox.y < exploreBox.y + exploreBox.height).toBe(
    true,
  );

  // expand the nested frame: its search appears inside it
  await expect(page.locator('.node[data-id="q:toolu_s2"]')).toHaveCount(0);
  await nested.getByRole("button", { name: /1 step/ }).click();
  await expect(nested).not.toHaveClass(/collapsed/);
  await expect(page.locator('.node[data-id="q:toolu_s2"]')).toHaveCount(1);

  // collapse the outer frame: its contents go
  await explore.getByRole("button", { name: /3 steps/ }).click();
  await expect(explore).toHaveClass(/collapsed/);
  await expect(page.locator('.node[data-id="q:toolu_s1"]')).toHaveCount(0);
});
