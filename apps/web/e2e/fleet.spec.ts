import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

// The Fleet, fed the way a real one is: hook lines appended to the bridge's inbox (under --fake, beside the
// recordings). No agent and no hook runs; the lines are what Claude Code's hooks would have written.

const INBOX = resolve("test-results/runs/inbox");
const REPO = resolve("../..");

test.afterEach(async ({ request }) => endActiveSession(request));

function hooks(session: string, provider = "claude") {
  mkdirSync(INBOX, { recursive: true });
  const file = join(INBOX, `${provider}-${new Date().toISOString().slice(0, 10)}.jsonl`);
  return (event: string, more: Record<string, unknown> = {}) =>
    appendFileSync(
      file,
      `${JSON.stringify({
        provider,
        t: Date.now(),
        task: "checkout",
        payload: { session_id: session, cwd: REPO, hook_event_name: event, ...more },
      })}\n`,
    );
}

test("a session started outside Argus appears on the fleet, updates live and opens read-only", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const hook = hooks(`e2e-${stamp}`);
  hook("UserPromptSubmit", { prompt: `Fix the cart total ${stamp}` });
  hook("PreToolUse", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_use_id: "t1" });

  await page.goto("/");
  await page.getByRole("button", { name: "Fleet" }).click();
  const tile = page.locator(`.fleet-tile[data-session="claude-e2e-${stamp}"]`);
  await expect(tile).toBeVisible({ timeout: 10_000 });
  await expect(tile).toContainText(`Fix the cart total ${stamp}`);
  await expect(tile).toContainText("Claude Code");
  await expect(tile).toContainText("checkout");
  await expect(tile.locator(".fleet-status")).toHaveText("Running npm test");
  // grouped under the repository its folder belongs to
  await expect(page.locator(".fleet-repo", { has: tile }).locator(".fleet-path")).toHaveText(REPO);

  // a permission prompt in the terminal shows here as waiting, without reloading
  hook("PermissionRequest", { tool_name: "Bash", tool_input: { command: "npm test" } });
  await expect(tile.locator(".fleet-status")).toHaveText("Waiting for someone", { timeout: 10_000 });
  await expect(tile).toHaveClass(/input/);

  // opening it follows the session on the canvas, with nothing to send it
  await tile.click();
  await expect(page.locator(".chatmeta")).toContainText("watching");
  await expect(page.locator(".msg-user").first()).toContainText(`Fix the cart total ${stamp}`);

  // it keeps following: the answer arrives when the agent stops
  hook("PostToolUse", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_use_id: "t1", tool_response: {} });
  hook("Stop", { last_assistant_message: `The total is right now ${stamp}.` });
  await expect(page.locator(".msg-answer").first()).toContainText(`The total is right now ${stamp}.`, {
    timeout: 10_000,
  });

  // Back returns to the fleet, where it has finished its turn
  await page.goBack();
  await expect(tile.locator(".fleet-status")).toContainText("Finished its turn");
});

test("sessions from different providers share one fleet, and their calls read the same", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const claude = hooks(`mix-a-${stamp}`);
  claude("UserPromptSubmit", { prompt: `Claude task ${stamp}` });
  claude("PreToolUse", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_use_id: "a1" });
  const codex = hooks(`mix-b-${stamp}`, "codex");
  codex("UserPromptSubmit", { prompt: `Codex task ${stamp}` });
  codex("PreToolUse", {
    tool_name: "apply_patch",
    tool_use_id: "b1",
    tool_input: { command: "*** Begin Patch\n*** Update File: src/cart.ts\n-a\n+b\n*** End Patch" },
  });

  await page.goto("/#fleet");
  const a = page.locator(`.fleet-tile[data-session="claude-mix-a-${stamp}"]`);
  const b = page.locator(`.fleet-tile[data-session="codex-mix-b-${stamp}"]`);
  await expect(a).toContainText("Claude Code", { timeout: 10_000 });
  await expect(b).toContainText("Codex");
  await expect(b.locator(".fleet-status")).toHaveText("Edit cart.ts");
  // the same repository and branch: one group holds both
  await expect(page.locator(".fleet-branch", { has: a })).toContainText(`Codex task ${stamp}`);

  await b.click();
  await expect(page.locator(".chatmeta")).toContainText("watching");
  await expect(page.locator(".msg-user").first()).toContainText(`Codex task ${stamp}`);
});

test("a second session starts while the first waits on you, and the first is reopened from the fleet", async ({
  page,
}) => {
  const stamp = Date.now().toString(36);
  const ask = async (text: string) => {
    await page.getByLabel("Question").fill(text);
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(page.locator(".msg-user").first()).toContainText(text);
    await expect(page.locator(".control.question.pending")).toBeVisible({ timeout: 15_000 });
  };
  await page.goto("/#canvas");
  await ask(`First forecast ${stamp}?`);

  // leave it waiting and start another: the first is not closed, and no longer blocks
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page.locator(".control.question.pending")).toHaveCount(0);
  await ask(`Second forecast ${stamp}?`);

  // both are on the fleet, each waiting on an answer
  await page.getByRole("button", { name: /Board/ }).click();
  await page.getByRole("button", { name: "Fleet" }).click();
  const first = page.locator(".fleet-tile", { hasText: `First forecast ${stamp}` });
  await expect(first).toHaveClass(/input/, { timeout: 10_000 });
  await expect(page.locator(".fleet-tile", { hasText: `Second forecast ${stamp}` })).toHaveClass(/input/);

  // reopening the first brings back its question, and answering it lets it finish
  await first.click();
  await expect(page.locator(".msg-user").first()).toContainText(`First forecast ${stamp}`);
  const card = page.locator(".control.question.pending");
  await card.getByRole("button", { name: /Bear/ }).click();
  await card.getByRole("button", { name: "Answer" }).click();
  await expect(page.locator(".msg-answer").first()).toContainText("2027", { timeout: 15_000 });
});
