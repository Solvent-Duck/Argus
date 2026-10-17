import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

test.afterEach(async ({ request }) => endActiveSession(request));

// The fake runtime replays fixtures/sessions/sourcing.jsonl (picked by name from the prompt): a sourcing run that
// screens companies with present_entities (then revises the list by id), flags risks with present_findings, drafts
// and revises an intro email with present_message, and sends it through a Gmail tool, which asks for permission.
test("objects: entity chips, findings by severity, and the envelope on the send's permission card", async ({
  page,
}) => {
  await page.goto("/#canvas");
  await page.getByLabel("Question").fill("sourcing: find clinic-software targets for Northwind and email the best fit");
  await page.getByRole("button", { name: "Ask" }).click();

  // the send waits on you, so everything before it is on the canvas
  const card = page.locator(".control.permission.pending").first();
  await expect(card).toBeVisible({ timeout: 20_000 });

  // entities: the revised list, best fit first, each with its score ring
  const list = page.locator(".node.vis-node.entity");
  await expect(list.locator(".ent")).toHaveCount(5);
  await expect(list.locator(".ent").first()).toHaveAttribute("data-entity", "brightpath");
  await expect(list.locator(".ent-fit").first()).toHaveAttribute("aria-label", "Fit 91 of 100");
  await expect(list.locator('.ent[data-entity="caregrid"]')).toHaveCount(0);
  await expect(list.locator('.ent[data-entity="medlo"] .ent-fit b')).toHaveText("79");

  // findings: worst open first, a glyph on every severity, the mitigated one last
  const flags = page.locator(".node.vis-node.finding");
  await expect(flags.locator(".fnd")).toHaveCount(4);
  await expect(flags.locator(".fnd").first()).toHaveAttribute("data-severity", "critical");
  await expect(flags.locator(".fnd").first().locator(".sev")).toHaveText("✕");
  await expect(flags.locator(".fnd").last()).toHaveClass(/\bmitigated\b/);
  await expect(flags.locator(".fnd-head")).toContainText("1 critical");

  // the message on the canvas: an envelope with the ask, waiting for approval
  const msg = page.locator(".node.vis-node.message");
  await expect(msg.locator(".msg-status")).toHaveText("Needs approval");
  await expect(msg.locator(".env-ask b").first()).toContainText("30 minutes before Thu Oct 22");

  // the permission card draws the envelope instead of the raw MCP input, with what changed since the last draft
  await expect(card.locator(".control-title")).toHaveText(
    "Send “Northwind Capital: intro and a quick question” to dana@brightpath.example with gmail",
  );
  const env = card.locator(".env-card");
  await expect(env.locator(".env-card-ask b")).toHaveText("30 minutes before Thu Oct 22 to talk about 2027 plans");
  await expect(env.locator(".env-card-fields")).toContainText("dana@brightpath.example");
  await expect(env.locator(".env-card-body summary")).toContainText("changed since the last draft");
  await expect(env.locator(".control-diff .add").first()).toContainText("payer integrations");
  await expect(card.locator(".env-mismatch")).toHaveCount(0);
  await expect(card.locator(".control-kv")).toBeHidden();

  // the Board shows the same envelope on the waiting agent's widget; approve it there
  await page.getByRole("button", { name: "Board" }).click();
  const widget = page.locator('.widget[data-agent="claude"]');
  await expect(widget.locator(".env-card .env-card-ask b")).toContainText("30 minutes before Thu Oct 22");
  await widget.getByRole("button", { name: "Allow", exact: true }).click();

  // once sent: the turn ends for review, and the widget leads with the list at tile size (top three by fit)
  await expect(widget).toHaveClass(/\breview\b/, { timeout: 20_000 });
  await expect(widget.locator(".widget-visual .vis.entity .ent")).toHaveCount(3);
  await expect(widget.locator(".dl-segs i")).toHaveCount(3);
  // open the agent from its widget, back into its canvas
  await widget.getByRole("button", { name: "Claude", exact: true }).click();
  await expect(page.locator(".node.vis-node.message .msg-status")).toHaveText("Sent");
  await expect(page.locator(".control.permission .control-outcome").first()).toHaveText("Allowed");
});
