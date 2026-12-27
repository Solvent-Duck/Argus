import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { repositoryOf } from "@argus/core";
import { expect, type Locator, test } from "@playwright/test";
import { endActiveSession } from "./helpers.ts";

// The Fleet, fed the way a real one is: hook lines appended to the bridge's inbox (under --fake, beside the
// recordings). No agent and no hook runs; the lines are what Claude Code's hooks would have written.

const INBOX = resolve(process.env.PW_DIR || "test-results", "runs/inbox");
const REPO = resolve("../..");
/** What the fleet calls this repository: `owner/name` from its remote, or its folder where it has none. */
const SHOWN = (() => {
  try {
    return (
      repositoryOf(execFileSync("git", ["-C", REPO, "config", "--get", "remote.origin.url"], { encoding: "utf8" })) ||
      REPO
    );
  } catch {
    return REPO;
  }
})();

test.afterEach(async ({ request }) => endActiveSession(request));

function hooks(session: string, provider = "claude", extra: Record<string, string> = {}) {
  mkdirSync(INBOX, { recursive: true });
  const file = join(INBOX, `${provider}-${new Date().toISOString().slice(0, 10)}.jsonl`);
  return (event: string, more: Record<string, unknown> = {}) =>
    appendFileSync(
      file,
      `${JSON.stringify({
        provider,
        t: Date.now(),
        task: "checkout",
        ...extra,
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
  await page.getByRole("button", { name: "List" }).click();
  const tile = page.locator(`.fleet-tile[data-at="agent/claude-e2e-${stamp}"]`);
  await expect(tile).toBeVisible({ timeout: 10_000 });
  await expect(tile).toContainText(`Fix the cart total ${stamp}`);
  await expect(tile).toContainText("Claude Code");
  await expect(tile).toContainText("checkout");
  await expect(tile.locator(".fleet-status")).toHaveText("Running npm test");
  // grouped under the repository its folder belongs to, named by its remote
  await expect(page.locator(".fleet-repo", { has: tile }).locator(".fleet-path")).toHaveText(SHOWN);

  // a permission prompt in the terminal shows here as waiting, without reloading
  hook("PermissionRequest", { tool_name: "Bash", tool_input: { command: "npm test" } });
  await expect(tile.locator(".fleet-status")).toHaveText("Asks before: npm test", { timeout: 10_000 });
  await expect(tile).toHaveClass(/input/);

  // the count of those that wait looks into them beside the fleet: what it was asked, what it is doing
  const peek = page.locator(".fleet-peek");
  await page.keyboard.press("p");
  await expect(peek.getByRole("heading", { level: 2 })).toHaveText(`Fix the cart total ${stamp}`);
  await expect(peek.locator(".peek-steps")).toContainText("npm test");
  await expect(peek.locator(".peek-waiting")).toContainText("Answer it where the session runs");
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);

  // a click goes to the session's own canvas, with no card on the way, and shows what it waits for there
  await tile.click();
  await expect(peek).toHaveCount(0);
  await expect(page.locator("#log .control")).toContainText("npm test");
  await expect(page.locator(".waiting-banner")).toBeVisible();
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

test("a repository shows a logo for each kind of agent in it, and each leads to its agents", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const name = `crew-${stamp}`;
  const extra = { repo: `/srv/${name}`, branch: "main", host: "build-box" };
  const start = (id: string, provider: string) => {
    const hook = hooks(`${id}-${stamp}`, provider, extra);
    hook("UserPromptSubmit", { prompt: `${id} ${stamp}` });
    return hook;
  };
  start("one", "claude");
  start("two", "claude")("PermissionRequest", { tool_name: "Bash", tool_input: { command: "npm test" } });
  start("three", "codex")("Stop");

  await page.goto("/#fleet");
  const repo = page.locator(".repo", { has: page.getByRole("button", { name, exact: true }) });
  const logos = repo.locator(".repo-crew button");
  await expect(logos).toHaveCount(2, { timeout: 10_000 });
  await expect(logos.first()).toHaveAccessibleName("Claude Code: 2 agents, 1 waiting, 1 working");
  await expect(logos.last()).toHaveAccessibleName("Codex: 1 agent, idle");
  await expect(repo.locator(`[data-at="agent/codex-three-${stamp}"] .logo.codex`)).toBeVisible();

  // the only one of its kind is gone to; of several, all the repository's agents are
  await logos.last().click();
  await expect(page.locator(".msg-user").first()).toContainText(`three ${stamp}`);
  await page.getByRole("button", { name: "All repositories" }).click();
  await logos.first().click();
  await expect(page).toHaveURL(/\/agents$/);
});

test("an agent's row ends with its answer, and the way back is the way you came", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const name = `back-${stamp}`;
  const hook = hooks(`back-${stamp}`, "claude", { repo: `/srv/${name}`, branch: "main", host: "build-box" });
  hook("UserPromptSubmit", { prompt: `Which cart ${stamp}?` });
  hook("Stop", { last_assistant_message: `**The second cart.**\n\nIt has the right total ${stamp}.` });

  // from its tree into the agent, and back out to the tree
  await page.goto(`/#fleet/${encodeURIComponent(`/srv/${name}`)}`);
  await page.locator(`.repo.alone [data-at="agent/claude-back-${stamp}"]`).click();
  await expect(page.locator(".msg-user").first()).toContainText(`Which cart ${stamp}?`);
  const path = page.getByRole("navigation", { name: "Where you are" });
  await expect(path.getByRole("button")).toHaveText(["All repositories", name]);
  await page.keyboard.press("Escape");
  await expect(page.locator(".repo.alone")).toHaveCount(1);

  // its row says how it came out, and opens into all of it
  await page.locator(".repo.alone .repo-agents").click();
  const row = page.getByRole("region", { name: `Which cart ${stamp}?` });
  const answer = row.locator(".row-box.answered");
  await expect(answer).toContainText("The second cart.", { timeout: 10_000 });
  await answer.click();
  await expect(row.locator(".row-text")).toContainText(`It has the right total ${stamp}.`);

  // through the agents on the way in is through them on the way out
  await row.locator(".row-head").click();
  await expect(path.getByRole("button")).toHaveText(["All repositories", name, "Agents"]);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/agents$/);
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
  await page.getByRole("button", { name: "List" }).click();
  const a = page.locator(`.fleet-tile[data-at="agent/claude-mix-a-${stamp}"]`);
  const b = page.locator(`.fleet-tile[data-at="agent/codex-mix-b-${stamp}"]`);
  await expect(a).toContainText("Claude Code", { timeout: 10_000 });
  await expect(b).toContainText("Codex");
  await expect(b.locator(".fleet-status")).toHaveText("Edit cart.ts");
  // the same repository and branch: one group holds both
  await expect(page.locator(".fleet-branch", { has: a })).toContainText(`Codex task ${stamp}`);

  // a session on another machine says which, and sits under the repository its own hook reported
  const far = hooks(`mix-c-${stamp}`, "claude", { host: "build-box", repo: `/srv/shop-${stamp}`, branch: "main" });
  far("UserPromptSubmit", { prompt: `Remote task ${stamp}` });
  const c = page.locator(`.fleet-tile[data-at="agent/claude-mix-c-${stamp}"]`);
  await expect(c).toContainText("build-box", { timeout: 10_000 });
  await expect(page.locator(".fleet-repo", { has: c }).locator(".fleet-path")).toHaveText(`/srv/shop-${stamp}`);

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
  await page.getByRole("button", { name: "All repositories" }).click();
  await page.getByRole("button", { name: "List" }).click();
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

  // the second is stopped from the fleet; then it sits idle in the background, and one button ends it
  await page.getByRole("button", { name: "All repositories" }).click();
  const second = page.locator(".fleet-tile", { hasText: `Second forecast ${stamp}` });
  await expect(second).toHaveClass(/input/, { timeout: 10_000 });
  // the latest to wait is the last in line
  await page.keyboard.press("p");
  await expect(page.locator(".fleet-peek h2").first()).toHaveText(`Second forecast ${stamp}?`);
  await page.locator(".fleet-peek").getByRole("button", { name: "Stop" }).click();
  await expect(second).toHaveClass(/idle/, { timeout: 10_000 });
  await page.getByRole("button", { name: "End 1 idle" }).click();
  await expect(second.locator(".fleet-status")).toContainText("Ended", { timeout: 10_000 });
  await expect(page.getByRole("button", { name: /End \d+ idle/ })).toHaveCount(0);
});

test("you go from one waiting session to the next, and answer from the fleet", async ({ page }) => {
  const stamp = Date.now().toString(36);
  await page.goto("/#canvas");
  await page.getByLabel("Question").fill(`Mine ${stamp}?`);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.locator(".control.question.pending")).toBeVisible({ timeout: 15_000 });
  // a later one, in a terminal
  const hook = hooks(`wait-${stamp}`);
  const command = `echo ${"long ".repeat(30)}${stamp}`;
  hook("UserPromptSubmit", { prompt: `Theirs ${stamp}` });
  hook("PermissionRequest", { tool_name: "Bash", tool_input: { command } });

  await page.goto("/#fleet");
  const theirs = page.locator(`.repo-session[data-at="agent/claude-wait-${stamp}"]`);
  await expect(theirs).toHaveClass(/input/, { timeout: 10_000 });
  const peek = page.locator(".fleet-peek");
  const title = peek.getByRole("heading", { level: 2 });
  // the count leads to the one that has waited longest; the latest is the one before it
  await page
    .locator(".board-summary")
    .getByRole("button", { name: /waiting/ })
    .click();
  await expect(peek.locator(".peek-queue")).toContainText(/^1 of \d+ waiting/);
  await page.keyboard.press("p");
  await expect(title).toHaveText(`Theirs ${stamp}`);
  // all it asks to do, and where to answer; there is nothing to press for it here
  await expect(peek.locator(".control")).toContainText(command);
  await expect(peek.locator(".peek-waiting")).toContainText(`Answer it where the session runs: ${REPO}`);
  await expect(peek.locator(".control-actions")).toHaveCount(0);

  await peek.getByRole("button", { name: "Previous" }).click();
  await expect(title).toHaveText(`Mine ${stamp}?`);
  await peek.locator(".control").getByRole("button", { name: /Bear/ }).click();
  await peek.locator(".control").getByRole("button", { name: "Answer" }).click();
  // it stays in front of you while it takes the answer; the next is one key away
  await expect(peek.locator(".control")).toHaveCount(0);
  await expect(title).toHaveText(`Mine ${stamp}?`);
  await expect(peek.locator(".peek-status")).not.toHaveClass(/input/, { timeout: 10_000 });
  await page.keyboard.press("n");
  await expect(title).toHaveText(`Theirs ${stamp}`);
});

/** A session in a terminal that asks before a command; gives what its hook said once it is answered. */
function askInTerminal(session: string, prompt: string, command: string): () => string {
  hooks(session)("UserPromptSubmit", { prompt });
  // the hook itself, as Claude Code runs it when it asks: it waits for an answer from either place
  const child = spawn(process.execPath, [resolve(REPO, "packages/bridge/src/hook.ts"), "claude", "answer"], {
    env: { ...process.env, ARGUS_INBOX: INBOX, CLAUDE_CODE_ENTRYPOINT: "cli", ARGUS_HOSTED: "" },
  });
  let out = "";
  child.stdout.on("data", (d) => {
    out += d;
  });
  const call = { tool_name: "Bash", tool_input: { command } };
  child.stdin.end(JSON.stringify({ session_id: session, cwd: REPO, hook_event_name: "PermissionRequest", ...call }));
  return () => out;
}

test("a session in a terminal takes its answer from the fleet", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const answered = askInTerminal(`far-${stamp}`, `Far ${stamp}`, `rm ${stamp}${"\necho more".repeat(60)}`);

  await page.goto("/#fleet");
  const row = page.locator(`.repo-session[data-at="agent/claude-far-${stamp}"]`);
  await expect(row).toHaveClass(/input/, { timeout: 10_000 });
  await page.keyboard.press("p");
  const card = page.locator(".fleet-peek .control");
  await expect(card).toContainText(`rm ${stamp}`);
  // however long the command and small the window, the answer is on screen without scrolling
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(card.getByRole("button", { name: "Deny…" })).toBeInViewport({ ratio: 1 });
  await card.getByRole("button", { name: "Deny…" }).click();
  await card.getByLabel("Reason for denying").fill("Keep it");
  await card.getByRole("button", { name: "Deny", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(row).not.toHaveClass(/input/, { timeout: 10_000 });
  expect(JSON.parse(answered()).hookSpecificOutput.decision).toEqual({ behavior: "deny", message: "Keep it" });
});

test("a session in a terminal takes its answer on its own canvas too", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const answered = askInTerminal(`near-${stamp}`, `Near ${stamp}`, `touch ${stamp}`);
  await page.goto("/#fleet");
  const row = page.locator(`.repo-session[data-at="agent/claude-near-${stamp}"]`);
  await expect(row).toHaveClass(/input/, { timeout: 10_000 });
  await row.click();
  const card = page.locator("#log .control");
  await expect(card).toContainText(`touch ${stamp}`);
  await card.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator(".waiting-banner")).toHaveCount(0);
  await expect.poll(answered).toContain('"allow"');
});

test("the hooks can tell that someone has Argus in front of them", async ({ page }) => {
  const opened = Date.now();
  await page.goto("/#fleet");
  // Codex's hook holds its terminal's prompt back only while this is fresh
  const said = () => statSync(join(INBOX, "../asks/watching"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  await expect.poll(said).toBeGreaterThanOrEqual(opened - 1000);
});

test("a swarm draws as a tree on the canvas, under its task, and nests on the list", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const task = `swarm-${stamp}`;
  const lead = hooks(`lead-${stamp}`, "claude", { task });
  lead("UserPromptSubmit", { prompt: `Lead ${stamp}` });
  lead("PreToolUse", { tool_name: "Bash", tool_input: { command: "codex exec fix" }, tool_use_id: "l1" });
  // two agents the lead started: they name it as their parent, whoever runs them
  const parent = `claude-lead-${stamp}`;
  const one = hooks(`one-${stamp}`, "codex", { task, parent });
  one("UserPromptSubmit", { prompt: `Worker one ${stamp}` });
  one("PermissionRequest", { tool_name: "Bash", tool_input: { command: "npm i" } });
  const two = hooks(`two-${stamp}`, "claude", { task, parent });
  two("UserPromptSubmit", { prompt: `Worker two ${stamp}` });

  // the canvas is how the fleet opens; by task, a swarm is a tree
  await page.goto("/#fleet");
  await page.getByRole("button", { name: "By task" }).click();
  const tile = (id: string) => page.locator(`.fleet-tile[data-at="agent/${id}"]`);
  const top = tile(parent);
  const kids = [tile(`codex-one-${stamp}`), tile(`claude-two-${stamp}`)];
  await expect(top).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".fleet-viewport")).toBeVisible();
  for (const k of kids) await expect(k).toBeVisible();
  // the children sit below the session that started them
  const y = async (l: typeof top) => (await l.boundingBox())?.y ?? 0;
  expect(await y(kids[0] as typeof top)).toBeGreaterThan(await y(top));
  expect(await y(kids[1] as typeof top)).toBeCloseTo(await y(kids[0] as typeof top), 0);
  expect(await page.locator(".fleet-edges path").count()).toBeGreaterThanOrEqual(2);
  // the one that needs someone is marked, and the lead says it started two
  await expect(kids[0] as typeof top).toHaveClass(/input/);
  await expect(top).toContainText("started 2");

  // the swarm has a frame of its own, named for the task
  await expect(page.locator(".fleet-frame.level-0", { hasText: task })).toBeVisible();

  // the list shows the same tree, the children nested under the lead
  await page.getByRole("button", { name: "List" }).click();
  const nest = page.locator(".fleet-tree", { has: top }).first().locator(".fleet-children");
  await expect(nest.locator(".fleet-tile")).toHaveCount(2);

  // a tile on the canvas goes to that session's own
  await page.getByRole("button", { name: "Canvas" }).click();
  await kids[1]?.click();
  await expect(page.locator(".msg-user").first()).toContainText(`Worker two ${stamp}`);
});

test("a session started in Argus works in the folder you pick, and the fleet groups it with that repository", async ({
  page,
}) => {
  const stamp = Date.now().toString(36);
  await page.goto("/#canvas");
  const picker = page.getByLabel("Folder to work in");
  await expect(page.locator(".pick.folder .pick-label")).toHaveText("Scratch");

  // a folder that does not exist is refused, with the reason, and nothing starts
  page.once("dialog", (d) => void d.accept("/no/such/folder/anywhere"));
  await picker.selectOption({ label: "Another folder…" });
  await page.getByLabel("Question").fill(`Nowhere ${stamp}?`);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.locator(".note.error")).toContainText("There is no folder at /no/such/folder/anywhere");

  // this repository: the path is typed, since a page cannot browse folders
  page.once("dialog", (d) => void d.accept(REPO));
  await picker.selectOption({ label: "Another folder…" });
  await expect(page.locator(".pick.folder .pick-label")).toHaveText(REPO.split("/").pop() ?? "");
  await page.getByLabel("Question").fill(`In the repo ${stamp}?`);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.locator(".control.question.pending")).toBeVisible({ timeout: 15_000 });

  await page.getByRole("button", { name: "All repositories" }).click();
  await page.getByRole("button", { name: "List" }).click();
  const tile = page.locator(".fleet-tile", { hasText: `In the repo ${stamp}` });
  await expect(tile).toContainText("Argus", { timeout: 10_000 });
  await expect(page.locator(".fleet-repo", { has: tile }).locator(".fleet-path")).toHaveText(SHOWN);
});

test("the fleet opens on each repository's git tree, and every part of it leads on", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const name = `shop-${stamp}`;
  const repo = resolve(process.env.PW_DIR || "test-results", name);
  mkdirSync(repo, { recursive: true });
  const id = ["-c", "user.name=Test", "-c", "user.email=t@example.com"];
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...id, ...args], { stdio: "ignore" });
  const commit = (file: string, message: string) => {
    writeFileSync(join(repo, file), `${message}\n`);
    git("add", ".");
    git("commit", "-m", message);
  };
  git("init", "-b", "main");
  commit("a.ts", `Start ${stamp}`);
  git("checkout", "-b", "cart-total");
  commit("cart.ts", `Add totals ${stamp}`);
  const hook = hooks(`tree-${stamp}`);
  const say = (event: string, more: Record<string, unknown> = {}) => hook(event, { cwd: repo, ...more });
  const command = `git commit -m "Add totals ${stamp}"`;
  say("UserPromptSubmit", { prompt: `Total the cart ${stamp}` });
  say("PreToolUse", { tool_name: "Bash", tool_input: { command }, tool_use_id: "c1" });
  say("PostToolUse", { tool_name: "Bash", tool_input: { command }, tool_use_id: "c1", tool_response: {} });
  say("PreToolUse", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_use_id: "c2" });
  say("PermissionRequest", { tool_name: "Bash", tool_input: { command: "npm test" } });

  await page.goto("/#fleet");
  const tree = page.locator(".repo", { has: page.getByRole("button", { name, exact: true }) });
  const row = tree.locator(`[data-at="agent/claude-tree-${stamp}"]`);
  await expect(row).toHaveClass(/input/, { timeout: 10_000 });

  // a session goes to its own canvas, straight from the top
  await row.click();
  await expect(page.locator("#viewport")).toBeVisible();
  await expect(page.locator(".msg-user").first()).toContainText(`Total the cart ${stamp}`);
  await page.getByRole("button", { name: "All repositories" }).click();

  // dragging from inside a repository only moves the canvas; a click anywhere in it opens it on its own, at an
  // address Back leaves again
  await expect(tree.locator(".repo-dot").first()).toBeVisible();
  await page.waitForTimeout(600); // the repositories find their places again as their histories load
  const box = await tree.boundingBox();
  if (!box) throw new Error("the repository is not drawn");
  // its lower right corner, where nothing is drawn
  const spot = { x: box.x + box.width - 5, y: box.y + box.height - 5 };
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  await page.mouse.move(spot.x - 40, spot.y - 20, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/#fleet$/);
  await page.mouse.click(spot.x - 40, spot.y - 20);
  await expect(page).toHaveURL(/#fleet\/.+/);
  await expect(page.locator(".repo")).toHaveCount(1);
  await expect(page.locator(".board-summary")).toContainText("1 session");
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Where you are" })).toContainText(name);

  // inside the tree are its agents: a row says what the agent did: the commit opens into its steps, where it is
  await page.getByRole("button", { name: "1 agent, 1 waiting" }).click();
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.locator(".repo")).toHaveCount(0);
  const agent = page.getByRole("region", { name: `Total the cart ${stamp}` });
  await expect(agent.locator(".fleet-status")).toContainText("Asks before: npm test");
  await expect(agent.getByRole("button", { name: /Since then/ })).toContainText("1 step");
  const made = agent.getByRole("button", { name: new RegExp(`Add totals ${stamp}`) }).first();
  await made.click();
  await expect(made).toHaveAttribute("aria-expanded", "true");
  await expect(agent.locator(".row-item")).toHaveCount(1);
  // a step inside goes to it on the agent's canvas, and Back comes back
  await agent.locator(".row-item").click();
  await expect(page.locator(".node.selected")).toContainText(`Add totals ${stamp}`);
  await page.goBack();

  // the branch says who is on it and what they committed
  const panel = page.locator(".fleet-peek");
  await agent.getByRole("button", { name: "cart-total" }).click();
  await expect(panel.locator(".peek-facts")).toHaveText("Not merged into main");
  await expect(panel).toContainText(`Total the cart ${stamp}`);
  // its commit shows the diff, and who made it
  await panel.getByRole("button", { name: `Add totals ${stamp}` }).click();
  await panel.locator("summary", { hasText: "cart.ts" }).click();
  await expect(panel.locator(".diff")).toContainText(`+Add totals ${stamp}`);
  await panel.getByRole("button", { name: `Start ${stamp}` }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(`Start ${stamp}`);
  await page.keyboard.press("Escape");

  // an agent's row goes to its canvas, and the way up from there is where you came from
  await agent.locator(".row-head").click();
  await expect(page.locator("#viewport")).toBeVisible();
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "Agents", exact: true }).click();
  await expect(agent).toBeVisible();

  // one that waits is looked into from the line; its repository and branch lead back
  await page.keyboard.press("n");
  await expect(panel.locator(".peek-waiting")).toBeVisible();
  await panel.getByRole("button", { name: "cart-total" }).click();
  await panel.getByRole("button", { name: `Add totals ${stamp}` }).click();
  // and the commit goes to the session that made it, at that commit
  await panel.getByRole("button", { name: `Total the cart ${stamp}` }).click();
  await expect(page.locator(".msg-user").first()).toContainText(`Total the cart ${stamp}`);
  await expect(page.locator(".node.selected")).toContainText(`Add totals ${stamp}`);

  // Escape goes out one level at a time
  await page.goBack();
  await expect(page).toHaveURL(/\/agents$/);
  await page.keyboard.press("Escape");
  await expect(page.locator(".repo.alone")).toHaveCount(1);
  // a branch with someone on it leads to them
  await page.locator(".repo.alone").getByRole("button", { name: "cart-total" }).click();
  await expect(page).toHaveURL(/\/agents\/cart-total$/);
  await expect(agent).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".repo.alone")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/#fleet$/);

  // zooming goes through the levels too: in to what is under the pointer, and out past the edge
  const pinch = async (at: Locator, dy: number, until: RegExp) => {
    await page.waitForTimeout(900); // the last level has been arrived at
    await at.hover();
    await page.keyboard.down("Control");
    for (let i = 0; i < 60 && !until.test(page.url()); i++) {
      await page.mouse.wheel(0, dy);
      await page.waitForTimeout(20);
    }
    await page.keyboard.up("Control");
    await expect(page).toHaveURL(until);
  };
  const stage = page.locator(".fleet-viewport");
  await pinch(tree.locator(".repo-name"), -40, /#fleet\/[^/]+$/);
  await pinch(page.locator(".repo.alone h2"), -40, /\/agents$/);
  await pinch(agent.locator(".row-head"), -40, /#canvas$/);
  await pinch(page.locator("#viewport"), 40, /\/agents$/);
  await pinch(stage, 40, /#fleet\/[^/]+$/);
  await pinch(stage, 40, /#fleet$/);
});

test("a repository's tickets flow beside its agents, and one an agent is on goes to that agent", async ({ page }) => {
  const stamp = Date.now().toString(36);
  // a team of its own, so that no other test's branch is one of its tickets
  const team = `T${stamp.slice(-6)}`.toUpperCase();
  const issue = (n: number, title: string, type: string, blockers: number[] = []) => ({
    identifier: `${team}-${n}`,
    title,
    url: `https://linear.app/x/issue/${team}-${n}`,
    description: n === 3 ? "Refund to the **same card**." : "",
    state: { name: { completed: "Done", started: "In Progress", unstarted: "Todo" }[type], type },
    cycle: { number: 14, name: "Sprint 14", isActive: true },
    inverseRelations: { nodes: blockers.map((b) => ({ type: "blocks", issue: { identifier: `${team}-${b}` } })) },
  });
  const nodes = [
    issue(1, "Payment intents", "completed"),
    issue(2, "Wallet buttons", "started", [1]),
    issue(3, "Refunds", "unstarted", [2]),
  ];
  writeFileSync(
    resolve(INBOX, "../linear.json"),
    JSON.stringify({ data: { issues: { pageInfo: { hasNextPage: false }, nodes } } }),
  );
  const name = `store-${stamp}`;
  const repo = resolve(process.env.PW_DIR || "test-results", name);
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  git("init", "-b", `me/${team.toLowerCase()}-2-wallet`);
  git("-c", "user.name=Test", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-m", "Start");
  const hook = hooks(`ticket-${stamp}`);
  hook("UserPromptSubmit", { cwd: repo, prompt: `Build the wallet ${stamp}` });
  hook("PreToolUse", { cwd: repo, tool_name: "Bash", tool_input: { command: "npm test" }, tool_use_id: "w1" });

  await page.goto("/#fleet");
  await page.getByRole("button", { name, exact: true }).click({ timeout: 10_000 });
  const tickets = page.getByRole("region", { name: "Tickets" });
  await expect(tickets.getByRole("heading")).toContainText("Sprint 14 in Linear, 1 of 3 done");
  await expect(tickets.locator(".lines path")).toHaveCount(2);

  // the one being worked on says what its agent is doing, and goes to it
  const wallet = tickets.getByRole("button", { name: /^Wallet buttons/ });
  await expect(wallet).toContainText("Running npm test");
  await wallet.click();
  const panel = page.locator(".fleet-peek");
  await expect(page.locator(".msg-user").first()).toContainText(`Build the wallet ${stamp}`);
  await expect(panel).toHaveCount(0);
  await page.goBack();

  // one nobody is on opens itself, clear of the panel, and leads to the tickets around it
  await tickets.getByRole("button", { name: /^Refunds/ }).click();
  await expect(panel).toContainText("No agent is on it.");
  await expect
    .poll(async () => {
      const [card, over] = [await tickets.locator(".ticket.selected").boundingBox(), await panel.boundingBox()];
      return !!card && !!over && card.x + card.width <= over.x;
    })
    .toBe(true);
  await expect(panel).toContainText("Refund to the same card.");
  await expect(panel.getByRole("link", { name: "Open in Linear" })).toHaveAttribute("href", new RegExp(`${team}-3$`));
  await panel.getByRole("button", { name: "Wallet buttons" }).click();
  await expect(panel).toContainText(`Build the wallet ${stamp}`);
  await expect(panel).toContainText("Payment intents");
  // the agent's row leads back to its ticket
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "1 agent, 1 working" }).click();
  const agent = page.getByRole("region", { name: `Build the wallet ${stamp}` });
  await agent.getByRole("button", { name: `${team}-2`, exact: true }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Wallet buttons");
});

test("the fleet follows an agent from the plan to the ticket, and shows it being rewritten", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const id = `P${stamp.slice(-6)}-7`.toUpperCase();
  const name = `plans-${stamp}`;
  const repo = resolve(process.env.PW_DIR || "test-results", name);
  mkdirSync(join(repo, "docs"), { recursive: true });
  writeFileSync(join(repo, "docs/plan.md"), `# The plan ${stamp}\n\nShip the wallet first.\n`);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  git("init", "-b", "main");
  git("-c", "user.name=Test", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-m", "Start");
  const hook = hooks(`plan-${stamp}`);
  const call = (tool_use_id: string, tool_name: string, tool_input: unknown, tool_response?: unknown) =>
    hook(tool_response === undefined ? "PreToolUse" : "PostToolUse", {
      cwd: repo,
      tool_name,
      tool_input,
      tool_use_id,
      ...(tool_response === undefined ? {} : { tool_response }),
    });
  hook("UserPromptSubmit", { cwd: repo, prompt: `Edit the plan in the tickets ${stamp}` });

  await page.goto("/#fleet");
  await expect(page.locator(`[data-at="agent/claude-plan-${stamp}"]`)).toBeVisible({ timeout: 10_000 });

  // it opens the plan: so does the fleet, at the file's place in its repository, on no branch's line
  const file_path = join(repo, "docs/plan.md");
  call("p1", "Read", { file_path });
  const panel = page.locator(".fleet-peek");
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("plan.md", { timeout: 10_000 });
  await expect(panel).toContainText("Ship the wallet first.");
  const file = page.locator(".repo-file.active", { hasText: "plan.md" });
  await expect(file).toBeInViewport({ ratio: 1 });
  call("p1", "Read", { file_path }, {});

  // then the ticket, which no tracker told Argus of: what goes is struck out and what is new is written in
  const was = { id, title: `Wallet ${stamp}`, description: "# Goal\n\nPay by card.\n\n# Done when\n\nIt works." };
  call("p2", "mcp__linear__get_issue", { id });
  call("p2", "mcp__linear__get_issue", { id }, [{ type: "text", text: JSON.stringify(was) }]);
  const description = "# Goal\n\nPay by wallet, in one tap.\n\n# Done when\n\nIt works.";
  call("p3", "mcp__linear__save_issue", { id, description });
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(was.title, { timeout: 10_000 });
  await expect(panel.locator("ins")).toContainText("Pay by wallet, in one tap.", { timeout: 10_000 });
  await expect(panel.locator("del")).toContainText("Pay by card.");
  await expect(panel).toContainText("is writing it");
  const card = page.locator(".ticket.writing");
  await expect(card).toContainText(was.title);
  await expect
    .poll(async () => {
      const [a, b] = [await card.boundingBox(), await panel.boundingBox()];
      return !!a && !!b && a.x >= 0 && a.x + a.width <= b.x;
    })
    .toBe(true);

  // moving the canvas yourself stops it: the next document does not take you away
  await page.mouse.move(200, 500);
  await page.mouse.wheel(0, 40);
  const follow = page.getByRole("button", { name: "Follow", exact: true });
  await expect(follow).toBeVisible();
  call("p4", "Read", { file_path });
  await expect(file).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(1500);
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(was.title);
  await follow.click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("plan.md", { timeout: 10_000 });

  // opened afresh, the page stays on everything: what was already under way does not take you off it
  await page.goto("/");
  await page.reload();
  await expect(page.locator(`[data-at="agent/claude-plan-${stamp}"]`)).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(1500);
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".path strong")).toHaveText("All repositories");
  await page.goBack();
  await expect(panel).toHaveCount(0);
  await page.locator(".repo-file", { hasText: "plan.md" }).click();

  // the file leads to the step that read it
  await panel.locator(".doc-by .linkbtn").click();
  await expect(page.locator("#viewport")).toBeVisible();
});

test("says what may leave this machine, and the page itself asks nothing of anyone else", async ({ page }) => {
  const elsewhere: string[] = [];
  page.on("request", (r) => {
    const { protocol, hostname } = new URL(r.url());
    if (/^(http|ws)s?:$/.test(protocol) && hostname !== "localhost") elsewhere.push(r.url());
  });
  await page.goto("/");
  const chip = page.getByRole("button", { name: "Local only" });
  await chip.click();
  const panel = page.getByRole("dialog", { name: "What may leave this machine" });
  await expect(panel).toContainText("Sessions stay on this machine");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  // named from a terminal: the page says so when it is next looked into
  const file = resolve(process.env.PW_DIR || "test-results", "home/share.json");
  mkdirSync(resolve(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ repositories: ["Acme/shop", "Mine/*"] }));
  try {
    await chip.click();
    await expect(page.getByRole("button", { name: "May report out: Acme/shop +1" })).toBeVisible();
    await expect(panel).toContainText("Mine/*");
  } finally {
    rmSync(file);
  }
  // the fonts are the page's own
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/"/g, ""));
  });
  expect(loaded).toContain("Geist Variable");
  expect(elsewhere).toEqual([]);
});
