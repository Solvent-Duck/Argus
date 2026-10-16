import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

test.afterEach(async ({ request }) => endActiveSession(request));
// two fake agents play their recordings in full first, which can take most of the default 30s
test.setTimeout(60_000);

// Claude plays fixtures/sessions/consult.jsonl and asks Researcher with consult_agent; the bridge sends the
// question to Researcher, which plays subagents.jsonl to answer, and the answer goes back to Claude.
test("one agent asks another, and the answer comes back", async ({ page }) => {
  await page.goto("/#canvas");
  const bar = page.getByRole("tablist", { name: "Agents" });
  await page.getByRole("button", { name: "Add an agent" }).click();
  await page.getByRole("menuitem", { name: /Researcher/ }).click();
  await bar.getByRole("tab", { name: /Claude/ }).click();
  await page.getByLabel("Question").fill("consult: ask Researcher who supplies EV batteries");
  await page.getByRole("button", { name: "Ask" }).click();

  // the consult nests in the shared thread; Researcher's own answering turn stays inside it
  const nested = page.locator(".nested", { hasText: "Asked Researcher" });
  await expect(nested).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".msg-answer")).toHaveCount(1, { timeout: 20_000 });
  await expect(page.locator(".msg-answer")).toContainText("Researcher says CATL leads");
  await expect(page.locator(".msg-user", { hasText: "your teammate, asks you" })).toHaveCount(0);
  await expect(page.locator(".nested", { hasText: "Explore: Survey EV battery suppliers" })).toHaveCount(0);
  await nested.locator(".nested-head").click();
  await expect(nested.locator(".nested-reply")).toContainText("CATL leads EV battery supply");

  // on the team canvas, the consult runs from Claude's card to where Researcher answered
  await page.getByRole("button", { name: "Team", exact: true }).click();
  await expect(page.locator(".node.territory")).toHaveCount(2);
  await expect(page.locator(".edge.consult")).toHaveCount(1);
  const card = page.locator('.node.call.k-consult[data-agent="claude"]');
  await expect(card).toContainText("CATL");
  await card.getByRole("button", { name: "Open Researcher" }).click();
  await expect(
    page.locator('.node.territory[data-agent="researcher"]').getByRole("button", { name: "Follow" }),
  ).toHaveAttribute("aria-pressed", "true");
});
