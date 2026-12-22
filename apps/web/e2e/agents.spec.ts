import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

test.afterEach(async ({ request }) => endActiveSession(request));

test("build a team, talk to two agents in one thread, and switch canvases", async ({ page }) => {
  await page.goto("/#canvas");
  const bar = page.getByRole("tablist", { name: "Agents" });
  await expect(bar.getByRole("tab")).toHaveCount(1);

  // add the Analyst from the library to the team for the next session
  await page.getByRole("button", { name: "Add an agent" }).click();
  await page.getByRole("menuitem", { name: /Analyst/ }).click();
  await expect(bar.getByRole("tab")).toHaveCount(2);

  // talk to Claude first
  await bar.getByRole("tab", { name: /Claude/ }).click();
  await page.getByLabel("Question").fill("Pick a color");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.locator(".control.question.pending")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".msg-user").first()).toContainText("to Claude");

  // the Analyst works on its own while Claude waits for us
  await bar.getByRole("tab", { name: /Analyst/ }).click();
  await expect(page.locator(".turnhead")).toHaveCount(0);
  await page.getByLabel("Question").fill("What is the 2027 Brent forecast?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".msg-user", { hasText: "to Analyst" })).toBeVisible();
  await expect(page.locator(".turnhead .turntext").first()).toContainText("2027 Brent");
  await expect(page.locator(".speaker", { hasText: "Analyst" }).first()).toBeVisible({ timeout: 15_000 });

  // both agents' questions show in the shared thread, each labelled; answer both
  await expect(page.locator(".control.question.pending")).toHaveCount(2, { timeout: 15_000 });

  // the board puts both agents waiting on us up front; opening one goes to its canvas
  await page.getByRole("button", { name: /^Board/ }).click();
  await expect(page.locator(".widget.input")).toHaveCount(2);
  await expect(page.locator(".board-summary")).toContainText("2 waiting for you");
  await page.locator(".widget", { hasText: "Analyst" }).getByRole("button", { name: "Analyst" }).click();
  await expect(page.locator(".turnhead .turntext").first()).toContainText("2027 Brent");

  for (let i = 0; i < 2; i++) {
    const card = page.locator(".control.question.pending").first();
    await card
      .getByRole("button", { name: /Bear|Blue|Red|Bull/ })
      .first()
      .click();
    await card.getByRole("button", { name: "Answer" }).click();
  }
  await expect(page.locator(".msg-answer")).toHaveCount(2, { timeout: 15_000 });

  // the canvas follows the selected agent
  await bar.getByRole("tab", { name: /Claude/ }).click();
  await expect(page.locator(".turnhead .turntext").first()).toContainText("Pick a color");
});

test("edit an agent on its card and save it to the library", async ({ page, request }) => {
  await page.goto("/#canvas");
  await page.getByRole("button", { name: /Open Claude's card/ }).click();
  const card = page.locator(".agent-card");
  await card.getByLabel("Name").fill("Desk Analyst");
  await card.getByLabel("Role").fill("Covers energy equities");
  await card.getByLabel("Instructions").fill("Cite EIA first.");
  await card.getByRole("button", { name: "Save for next session" }).click();
  await expect(page.getByRole("tab", { name: /Desk Analyst/ })).toBeVisible();
  await card.getByRole("button", { name: "Save to library" }).click();
  await expect(card).toContainText("Saved to your library.");
  const lib = (await (await request.get("/api/agents")).json()) as { name: string; role: string }[];
  expect(lib.find((a) => a.name === "Desk Analyst")).toMatchObject({ role: "Covers energy equities" });
});

test("@ picks who you are talking to", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByRole("button", { name: "Add an agent" }).click();
  await page.getByRole("menuitem", { name: /Researcher/ }).click();
  await page.getByRole("tab", { name: /Claude/ }).click();
  await page.getByLabel("Question").fill("Hey @Rese");
  await expect(page.getByRole("listbox", { name: "Agents" })).toBeVisible();
  await page.getByLabel("Question").press("Enter");
  await expect(page.getByLabel("Question")).toHaveValue("Hey @Researcher ");
  await expect(page.getByRole("tab", { name: /Researcher/ })).toHaveAttribute("aria-selected", "true");
});

test("sub-agent runs show as nested threads, collapsed until opened", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByRole("combobox", { name: "Run" }).selectOption("synthetic");
  const nested = page.locator(".nested", { hasText: "general-purpose" }).first();
  await expect(nested).toBeVisible();
  await expect(nested.locator(".nested-steps")).toHaveCount(0);
  await nested.locator(".nested-head").click();
  await expect(nested.locator(".nested-steps li")).toHaveCount(3);
  await nested.locator(".nested-steps button").first().click();
  await expect(page.getByRole("complementary", { name: "Inspector" })).toBeVisible();
});

test("consults show as nested threads and as cards that open the other agent", async ({ page }) => {
  await page.goto("/#canvas");
  await page.getByRole("combobox", { name: "Run" }).selectOption("synthetic");
  const consult = page.locator(".nested", { hasText: "Asked" }).first();
  await consult.locator(".nested-head").click();
  await expect(consult.locator(".nested-reply")).toContainText("hold up");
  await expect(page.locator(".node.call.k-consult").first()).toBeAttached();
});
