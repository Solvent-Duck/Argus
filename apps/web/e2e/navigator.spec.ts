import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

// The navigator under --fake has no model: it goes to whatever has the words of the message.

const RUNS = resolve(process.env.PW_DIR || "test-results", "runs");
test.afterEach(async ({ request }) => endActiveSession(request));

function agent(session: string, repo: string, prompt: string) {
  mkdirSync(join(RUNS, "inbox"), { recursive: true });
  const say = (event: string, more: Record<string, unknown>) =>
    appendFileSync(
      join(RUNS, "inbox", `claude-${new Date().toISOString().slice(0, 10)}.jsonl`),
      `${JSON.stringify({
        provider: "claude",
        t: Date.now(),
        payload: { session_id: session, cwd: repo, hook_event_name: event, ...more },
      })}\n`,
    );
  say("UserPromptSubmit", { prompt });
  say("PreToolUse", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_use_id: "n1" });
}
const ask = async (page: Page, text: string) => {
  const box = page.getByRole("textbox", { name: "Where to" });
  await box.fill(text);
  await box.press("Enter");
};
/** Whether this is inside the canvas's window, clear of the panel beside it. */
const inSight = (page: Page, at: string) =>
  expect
    .poll(() =>
      page.evaluate((path) => {
        const el = [...document.querySelectorAll(`.fleet-world [data-at="${path}"]`)].at(-1)?.getBoundingClientRect();
        const v = document.querySelector(".fleet-viewport")?.getBoundingClientRect();
        const right = document.querySelector(".fleet-peek")?.getBoundingClientRect().left ?? v?.right ?? 0;
        return !!el && !!v && el.left >= v.left && el.right <= right + 1 && el.top >= v.top && el.bottom <= v.bottom;
      }, at),
    )
    .toBe(true);

test("asking the navigator moves the canvas, and what it names leads there again", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const name = `nav-${stamp}`;
  const repo = resolve(RUNS, "..", name);
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  const commit = (message: string) =>
    git("-c", "user.name=Test", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-m", message);
  git("init", "-b", "main");
  // more commits than are drawn, so that the one asked for is folded away
  for (let i = 0; i < 12; i++) commit(i === 5 ? `Buried ${stamp}` : `Step ${i}`);
  // more agents than are drawn on a branch
  for (let i = 0; i < 9; i++) agent(`nav-${stamp}-${i}`, repo, `${i % 4 ? "Plain" : `Special-${stamp}`} job ${i}`);

  await page.goto("/#fleet");
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible({ timeout: 10_000 });
  const nav = page.getByRole("complementary", { name: "Navigator" });
  await expect(nav).toContainText("Say what you want to see");

  // one place opens: its repository alone, its fold opened, its panel beside it
  await ask(page, `Buried ${stamp}`);
  const panel = page.locator(".fleet-peek");
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(`Buried ${stamp}`);
  const dot = page.locator(".repo-dot[aria-pressed='true']");
  await inSight(page, (await dot.getAttribute("data-at")) ?? "");

  // the way back is in the conversation
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await nav.getByRole("button", { name: `Went to Buried ${stamp}` }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(`Buried ${stamp}`);

  // several are framed and lit up together
  await ask(page, `Special-${stamp}`);
  await expect(nav.getByRole("button", { name: "Showing 3 places" })).toBeVisible();
  await expect(panel).toHaveCount(0);
  for (const i of [0, 4, 8]) {
    await inSight(page, `agent/claude-nav-${stamp}-${i}`);
    await expect(page.locator(`[data-at="agent/claude-nav-${stamp}-${i}"]`).last()).toHaveCSS("outline-style", "solid");
  }
  await page.getByRole("button", { name: "Clear 3 marks" }).click();
  await expect(page.locator(`[data-at="agent/claude-nav-${stamp}-0"]`).last()).not.toHaveCSS("outline-style", "solid");

  // a link in the reply goes to what it names
  await nav.getByRole("button", { name: "this one" }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toContainText(`Special-${stamp} job`);

  // it reads the canvas you see, and says when there is nothing
  await ask(page, `nothing-${stamp}`);
  await expect(nav).toContainText(`Nothing has "nothing-${stamp}"`);
  await nav.getByRole("button", { name: "Start over" }).click();
  await expect(nav).toContainText("Say what you want to see");
});

test("an agent is spoken to from the fleet, without leaving it", async ({ page }) => {
  const stamp = Date.now().toString(36);
  await page.goto("/#canvas");
  await page.locator("#q").fill(`Talk ${stamp}`);
  await page.keyboard.press("Enter");
  await expect(page.locator(".msg-user").first()).toContainText(`Talk ${stamp}`);
  await page.goto("/#fleet");
  await ask(page, `Talk ${stamp}`);
  const panel = page.locator(".fleet-peek");
  await panel.getByRole("button", { name: "Talk to it" }).click();
  const chat = page.locator("#chat");
  await expect(chat).toBeVisible();
  await expect(chat.locator(".chat-about")).toContainText(`Talk ${stamp}`);
  await expect(page).toHaveURL(/#fleet/);
  await expect(page.locator("#navigator")).toBeHidden();
  // the navigator is where it was left
  await chat.getByRole("button", { name: "Navigator" }).click();
  await expect(page.locator("#navlog")).toContainText(`Talk ${stamp}`);

  // it is in no repository, which is a level like any other
  await page.getByRole("button", { name: "All repositories" }).or(page.locator(".path strong")).first().click();
  await page.locator(".repo").getByRole("button", { name: "No repository" }).click();
  await expect(page.locator(".repo.alone")).toContainText(`Talk ${stamp}`);
  await page.reload();
  await expect(page.locator(".repo.alone")).toContainText(`Talk ${stamp}`);
});
