import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { repositoryOf } from "@argus/core";
import { expect, test } from "@playwright/test";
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
  await page.getByRole("button", { name: "Fleet" }).click();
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
  await expect(tile.locator(".fleet-status")).toHaveText("Waiting for someone", { timeout: 10_000 });
  await expect(tile).toHaveClass(/input/);

  // a click looks into it beside the fleet: what it was asked, what it is doing, and that it waits
  await tile.click();
  const peek = page.locator(".fleet-peek");
  await expect(peek.getByRole("heading", { level: 2 })).toHaveText(`Fix the cart total ${stamp}`);
  await expect(peek.locator(".peek-steps")).toContainText("npm test");
  await expect(peek.locator(".peek-waiting")).toContainText("Answer it where the session runs");
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);

  // opening it follows the session on the canvas, with nothing to send it
  await tile.click();
  await peek.getByRole("button", { name: "Open canvas" }).click();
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
  await expect(peek.locator(".peek-said")).toContainText(`The total is right now ${stamp}.`);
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
  await page.locator(".fleet-peek").getByRole("button", { name: "Open canvas" }).click();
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
  await page.getByRole("button", { name: "List" }).click();
  const first = page.locator(".fleet-tile", { hasText: `First forecast ${stamp}` });
  await expect(first).toHaveClass(/input/, { timeout: 10_000 });
  await expect(page.locator(".fleet-tile", { hasText: `Second forecast ${stamp}` })).toHaveClass(/input/);

  // reopening the first brings back its question, and answering it lets it finish
  await first.click();
  await page.locator(".fleet-peek").getByRole("button", { name: "Open to answer" }).click();
  await expect(page.locator(".msg-user").first()).toContainText(`First forecast ${stamp}`);
  const card = page.locator(".control.question.pending");
  await card.getByRole("button", { name: /Bear/ }).click();
  await card.getByRole("button", { name: "Answer" }).click();
  await expect(page.locator(".msg-answer").first()).toContainText("2027", { timeout: 15_000 });

  // the second is stopped from the fleet; then it sits idle in the background, and one button ends it
  await page.getByRole("button", { name: /Board/ }).click();
  await page.getByRole("button", { name: "Fleet" }).click();
  const second = page.locator(".fleet-tile", { hasText: `Second forecast ${stamp}` });
  await second.click();
  await page.locator(".fleet-peek").getByRole("button", { name: "Stop" }).click();
  await expect(second).toHaveClass(/idle/, { timeout: 10_000 });
  await page.getByRole("button", { name: "End 1 idle" }).click();
  await expect(second.locator(".fleet-status")).toContainText("Ended", { timeout: 10_000 });
  await expect(page.getByRole("button", { name: /End \d+ idle/ })).toHaveCount(0);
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

  // from a tile on the canvas you can walk the swarm, then open a session
  await page.getByRole("button", { name: "Canvas" }).click();
  await top.click();
  const peek = page.locator(".fleet-peek");
  await peek.getByRole("button", { name: `Worker two ${stamp}` }).click();
  await expect(peek.getByRole("heading", { level: 2 })).toHaveText(`Worker two ${stamp}`);
  await expect(peek.locator(".peek-links")).toContainText(`Lead ${stamp}`);
  await peek.getByRole("button", { name: "Open canvas" }).click();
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

  await page.getByRole("button", { name: /Board/ }).click();
  await page.getByRole("button", { name: "Fleet" }).click();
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

  // the repository opens on its own, at an address Back leaves again
  await tree.getByRole("button", { name, exact: true }).click();
  await expect(page.locator(".repo")).toHaveCount(1);
  await expect(page.locator(".board-summary")).toContainText("1 session");
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Where you are" })).toContainText(name);

  // below the tree, a row says what the agent did: the commit opens into its steps, where it is
  const agent = page.getByRole("region", { name: `Total the cart ${stamp}` });
  await expect(agent.locator(".fleet-status")).toContainText("Waiting for someone");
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
  await tree.getByRole("button", { name: "cart-total" }).click();
  await expect(panel.locator(".peek-facts")).toHaveText("Not merged into main");
  await expect(panel).toContainText(`Total the cart ${stamp}`);
  // its commit shows the diff, and who made it
  await panel.getByRole("button", { name: `Add totals ${stamp}` }).click();
  await panel.locator("summary", { hasText: "cart.ts" }).click();
  await expect(panel.locator(".diff")).toContainText(`+Add totals ${stamp}`);
  await panel.getByRole("button", { name: `Start ${stamp}` }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(`Start ${stamp}`);
  await page.keyboard.press("Escape");

  // a session is looked into; its repository and branch lead back
  await row.click();
  await expect(panel.locator(".peek-waiting")).toBeVisible();
  await panel.getByRole("button", { name: "cart-total" }).click();
  await panel.getByRole("button", { name: `Add totals ${stamp}` }).click();
  // and the commit goes to the session that made it, at that commit
  await panel.getByRole("button", { name: `Total the cart ${stamp}` }).click();
  await expect(page.locator(".msg-user").first()).toContainText(`Total the cart ${stamp}`);
  await expect(page.locator(".node.selected")).toContainText(`Add totals ${stamp}`);

  await page.goBack();
  await expect(page.locator(".repo")).toHaveCount(1);
  await page.goBack();
  await expect(page).toHaveURL(/#fleet$/);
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
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(`Build the wallet ${stamp}`);

  await page.keyboard.press("Escape");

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
  const agent = page.getByRole("region", { name: `Build the wallet ${stamp}` });
  await agent.getByRole("button", { name: `${team}-2`, exact: true }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Wallet buttons");
});
