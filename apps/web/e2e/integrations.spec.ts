import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

// toolkit-setup (hand-built, see scripts/make-toolkit-fixture.ts): a Linear MCP call that asks for input through a
// form elicitation, then `/setup`, which lists capabilities and saves a toolkit once the user approves.

test.afterEach(async ({ request }) => endActiveSession(request));

test("elicitation form, capability rail, /setup with toolkit review, and the canvas redraws", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByLabel("Question").fill("toolkit-setup: find the open login bugs in Linear");
  await page.getByRole("button", { name: "Ask" }).click();

  // the MCP server's form: a required enum, a boolean and a bounded integer
  const form = page.locator(".control.elicitation.pending");
  await expect(form).toBeVisible({ timeout: 15_000 });
  await expect(form).toContainText("Which team's issues should I search?");
  await form.getByLabel("At most").fill("80");
  await form.getByRole("button", { name: "Submit" }).click();
  await expect(form.locator(".elicit-err")).toHaveText(["Required", "At most 50"]);
  await form.getByLabel("Team").selectOption("ENG");
  await form.getByLabel("At most").fill("10");
  await form.getByRole("button", { name: "Submit" }).click();
  await expect(page.locator(".control.elicitation .control-outcome")).toHaveText("Provided");
  await expect(page.locator(".control.elicitation .control-kv")).toContainText("ENG");
  await expect(page.locator(".msg-answer")).toContainText("ENG-412", { timeout: 15_000 });

  // the rail lists servers with status, hides Argus's own, and counts tools on the default look
  const rail = page.locator(".caprail");
  await expect(rail.locator(".chipbtn")).toContainText("2 servers · 1 skill");
  await rail.locator(".chipbtn").click();
  const panel = page.getByRole("dialog", { name: "Capabilities" });
  await expect(panel.locator(".caprail-list li")).toHaveCount(2);
  await expect(panel).toContainText("needs sign-in");
  await expect(panel.locator(".caprail-list")).not.toContainText("argus");
  await expect(panel).toContainText("3 tools use the default look");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(/#canvas$/); // it closes the panel, and does not leave the agent

  // slash autocomplete completes /se to /setup; Enter then sends it
  const box = page.getByLabel("Question");
  await box.fill("/se");
  const menu = page.getByRole("listbox", { name: "Commands" });
  await expect(menu.getByRole("option").first()).toContainText("/setup");
  await box.press("Tab");
  await expect(box).toHaveValue("/setup ");
  await box.press("Enter");
  await expect(page.locator(".msg-user .cmd-chip")).toHaveText("/setup");

  // saving the toolkit asks first, and shows what it would add
  const perm = page.locator(".control.permission.pending");
  await expect(perm).toBeVisible({ timeout: 15_000 });
  await expect(perm).toContainText("Save how the canvas draws these tools");
  await expect(perm.locator(".toolkit-diff li")).toHaveCount(3);
  await perm.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator(".msg-answer")).toHaveCount(2, { timeout: 15_000 });

  // the Linear card from the first turn now wears the toolkit's look
  const card = page.locator('.node.call[data-id="w:toolu_lin1"]');
  await expect(card).toContainText("Linear · login");
  await expect(card).toContainText("2 issues · first ENG-412");
  await expect(rail.locator(".caprail-count")).toHaveCount(0);
});
