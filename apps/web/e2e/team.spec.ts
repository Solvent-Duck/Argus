import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

test.afterEach(async ({ request }) => endActiveSession(request));
// two fake agents play their recordings in full first, which can take most of the default 30s
test.setTimeout(60_000);
test.use({ actionTimeout: 15_000 });

// Two agents on the fake runtime both replay fixtures/sessions/subagents.jsonl (picked by name from the prompt),
// so they read the same sources: the team canvas shows both territories, a cursor each, and a commons.
test("the team canvas shows every agent's work, with Follow, Solo and Hide", async ({ page }) => {
  await page.goto("/#canvas");
  const bar = page.getByRole("tablist", { name: "Agents" });
  await page.getByRole("button", { name: "Add an agent" }).click();
  await page.getByRole("menuitem", { name: /Researcher/ }).click();

  await bar.getByRole("tab", { name: /Claude/ }).click();
  await page.getByLabel("Question").fill("Run the subagents scenario");
  await page.getByRole("button", { name: "Ask" }).click();
  await bar.getByRole("tab", { name: /Researcher/ }).click();
  await page.getByLabel("Question").fill("Run the subagents scenario too");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".msg-answer")).toHaveCount(2, { timeout: 20_000 });

  await page.getByRole("button", { name: "Team", exact: true }).click();
  const territories = page.locator(".node.territory");
  await expect(territories).toHaveCount(2);
  await expect(page.locator(".cursor")).toHaveCount(2);
  await expect(page.locator(".node.commons").first()).toBeVisible();
  await expect(page.locator(".edge.shared").first()).toBeAttached();

  const researcher = page.locator('.node.territory[data-agent="researcher"]');
  await expect(researcher.locator(".name")).toHaveText("Researcher");

  // Follow zooms in on one agent and keeps following it
  const follow = researcher.getByRole("button", { name: "Follow" });
  await follow.click();
  await expect(follow).toHaveAttribute("aria-pressed", "true");

  // Solo dims everyone else (fit first: following frames the agent's latest work, which can leave its header out)
  await page.getByRole("button", { name: /^(Fit|Following)$/ }).click();
  await researcher.getByRole("button", { name: "Solo" }).click();
  await expect(page.locator('.cursor.dim[data-actor="claude"]')).toBeAttached();
  await expect(page.locator('.cursor[data-actor="researcher"]')).not.toHaveClass(/\bdim\b/);
  await expect(page.locator('.node.dim[data-agent="researcher"]')).toHaveCount(0);
  await researcher.getByRole("button", { name: "Solo" }).click();
  await expect(page.locator(".node.dim")).toHaveCount(0);

  // Hide takes an agent off the canvas, and with it the commons; Show brings it back (fit first: following
  // Researcher, Claude's header is off-screen)
  await page.getByRole("button", { name: /^(Fit|Following)$/ }).click();
  await page.locator('.node.territory[data-agent="claude"]').getByRole("button", { name: "Hide" }).click();
  await expect(territories).toHaveCount(1);
  await expect(page.locator(".node.commons")).toHaveCount(0);
  await page.getByRole("button", { name: "1 hidden · Show" }).click();
  await expect(territories).toHaveCount(2);

  // clicking a card selects it in its own agent's terms, and addresses that agent
  await page.getByRole("button", { name: /^(Fit|Following)$/ }).click();
  await page.locator('.node.source[data-agent="claude"]').first().click();
  await expect(bar.getByRole("tab", { name: /Claude/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".inspector")).toBeVisible();
});
