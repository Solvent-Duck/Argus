import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { openSample } from "./helpers.ts";

// The run canvas as a flow: what set a turn off, what it read beside what it did, what came of it, and where it led.
// Fed like the Fleet's tests, by hook lines; no agent runs.
const INBOX = resolve(process.env.PW_DIR || "test-results", "runs/inbox");

function hooks(session: string, extra: Record<string, string> = {}) {
  mkdirSync(INBOX, { recursive: true });
  const file = join(INBOX, `claude-${new Date().toISOString().slice(0, 10)}.jsonl`);
  let n = 0;
  const line = (event: string, more: Record<string, unknown> = {}) =>
    appendFileSync(
      file,
      `${JSON.stringify({
        provider: "claude",
        t: Date.now(),
        host: "box",
        ...extra,
        payload: { session_id: session, cwd: "/w", hook_event_name: event, ...more },
      })}\n`,
    );
  return {
    line,
    call: (tool_name: string, tool_input: Record<string, unknown>, tool_response: unknown = "ok") => {
      const tool_use_id = `t${++n}`;
      line("PreToolUse", { tool_name, tool_input, tool_use_id });
      line("PostToolUse", { tool_name, tool_input, tool_use_id, tool_response });
    },
  };
}

test("a turn reads from its trigger through its actions to its answer, and folds what is long", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const lead = hooks(`flow-${stamp}`);
  lead.line("UserPromptSubmit", { prompt: `Fix the total ${stamp}` });
  lead.call("Read", { file_path: "/w/src/cart.ts" });
  for (let i = 0; i < 14; i++) lead.call("Bash", { command: `echo ${i}`, description: `Step ${i}` });
  lead.call("Bash", { command: "git push", description: "Push it" });
  const child = hooks(`child-${stamp}`, { parent: `claude-flow-${stamp}` });
  child.line("UserPromptSubmit", { prompt: `Check the relay ${stamp}` });
  child.line("Stop", { last_assistant_message: "It is up." });
  lead.line("Stop", { last_assistant_message: `The total is right ${stamp}.` });

  await page.goto("/#fleet");
  await page.getByRole("button", { name: "List" }).click();
  await page.locator(`.fleet-tile[data-session="claude-flow-${stamp}"]`).click();
  await page.locator(".fleet-peek").getByRole("button", { name: "Open canvas" }).click();

  // trigger, actions and output, left to right, none smaller than can be read
  const trigger = page.locator(".node.turnhead");
  const answer = page.locator(".node.answer");
  await expect(trigger).toContainText(`Fix the total ${stamp}`);
  await expect(answer).toContainText(`The total is right ${stamp}.`);
  const action = page.locator(".node.call").first();
  const x = async (l: typeof trigger) => (await l.boundingBox())?.x ?? 0;
  await expect.poll(() => x(answer)).toBeLessThan(1040);
  expect(await x(trigger)).toBeLessThan(await x(action));
  expect(await x(action)).toBeLessThan(await x(answer));
  const zoom = Number.parseInt((await page.locator(".zoomval").textContent()) ?? "0", 10);
  expect(zoom).toBeGreaterThan(70);

  // the middle is folded, and opens
  await expect(page.locator(".node.call")).toHaveCount(7);
  await page.getByRole("button", { name: /8 more actions/ }).click();
  await expect(page.getByRole("button", { name: "Show fewer actions" })).toBeAttached();
  await page.getByRole("button", { name: "Whole run" }).click();
  await expect(page.locator(".node.call")).toHaveCount(15);

  // what it set off is there: a push, and a session, which opens in its place
  await expect(page.locator(".node.next")).toContainText(["Pushed to the remote", `Check the relay ${stamp}`]);
  await page.locator(".node.next", { hasText: "Check the relay" }).getByRole("button", { name: "Open" }).click();
  await expect(page.locator(".msg-user").first()).toContainText(`Check the relay ${stamp}`);
  // which says what started it, and leads back
  await page
    .locator(".node.turnhead")
    .getByRole("button", { name: `Fix the total ${stamp}` })
    .click();
  await expect(page.locator(".msg-user").first()).toContainText(`Fix the total ${stamp}`);
});

test("pointing at a card brings out its links", async ({ page }) => {
  await openSample(page);
  await expect(page.locator(".edge.near")).toHaveCount(0);
  await page.locator(".node.source").first().hover();
  await expect(page.locator(".edge.near").first()).toBeAttached();
});
