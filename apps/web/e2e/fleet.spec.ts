import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

// The Fleet, fed the way a real one is: hook lines appended to the bridge's inbox (under --fake, beside the
// recordings). No agent and no hook runs; the lines are what Claude Code's hooks would have written.

const INBOX = resolve("test-results/runs/inbox");
const REPO = resolve("../..");

test.afterEach(async ({ request }) => endActiveSession(request));

function hooks(session: string) {
  mkdirSync(INBOX, { recursive: true });
  const file = join(INBOX, `claude-${new Date().toISOString().slice(0, 10)}.jsonl`);
  return (event: string, more: Record<string, unknown> = {}) =>
    appendFileSync(
      file,
      `${JSON.stringify({
        provider: "claude",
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
