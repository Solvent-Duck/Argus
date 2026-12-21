import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentEvent, apply, freshState, parseJsonl } from "@argus/core";
import { describe, expect, it } from "vitest";
import { CLAUDE_EVENTS, withClaudeHooks, withoutClaudeHooks } from "../src/hooks.ts";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { Inbox } from "../src/runtime/inbox.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { QUESTION_SCENARIO, testConfig, tmpRuns } from "./helpers.ts";

const fixture = readFileSync(fileURLToPath(new URL("../../../fixtures/hooks/claude.jsonl", import.meta.url)), "utf8")
  .split("\n")
  .filter(Boolean);
const ID = "claude-11111111-2222-3333-4444-555555555555";
const HOOK = fileURLToPath(new URL("../src/hook.ts", import.meta.url));
const git = () => ({ repo: "/home/user/shop", branch: "fix/cart" });

function setup() {
  const runs = tmpRuns();
  const dir = join(runs, "inbox");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "claude-2026-12-21.jsonl");
  const write = (lines: string[], end = "\n") => appendFileSync(file, lines.join("\n") + end);
  return { runs, dir, file, write, recording: () => parseJsonl(readFileSync(join(runs, `${ID}.jsonl`), "utf8")) };
}
const NOW = Date.parse("2026-12-21T12:00:00Z");

describe("inbox", () => {
  it("records a watched session with where it runs, and says when it changed", () => {
    const t = setup();
    let changes = 0;
    const inbox = new Inbox({ dir: t.dir, runsDir: t.runs, onChange: () => changes++, git });
    t.write(fixture.slice(0, 4));
    inbox.poll(NOW);
    expect(changes).toBe(1);
    const evs = t.recording();
    expect(evs[0]).toMatchObject({ subtype: "header", runtime: "hook", repo: "/home/user/shop", branch: "fix/cart" });
    expect(evs.map((e) => e.seq)).toEqual(evs.map((_, i) => i + 1));
    expect(inbox.summaries().get(ID)).toMatchObject({
      title: "Fix the failing cart test",
      provider: "claude",
      origin: "external",
      repo: "/home/user/shop",
      branch: "fix/cart",
      task: "fleet-p1",
      status: "running",
      verb: "Running npm test",
      resumable: false,
    });
    inbox.poll(NOW); // nothing new
    expect(changes).toBe(1);
  });

  it("waits for a line still being written, and follows listeners live", () => {
    const t = setup();
    const inbox = new Inbox({ dir: t.dir, runsDir: t.runs, git });
    const [first = "", second = ""] = fixture;
    t.write([first, second.slice(0, 40)], "");
    inbox.poll(NOW);
    const seen: AgentEvent[] = [];
    inbox.get(ID)?.onEvent((e) => seen.push(e));
    expect(t.recording().some((e) => e.type === "argus" && e.subtype === "turn")).toBe(false);
    t.write([second.slice(40)]);
    inbox.poll(NOW);
    expect(seen.map((e) => (e as { subtype?: string }).subtype)).toEqual(["turn", "session"]);
  });

  it("carries on after a restart: no line twice, one header, turns and seq continuing", () => {
    const t = setup();
    t.write(fixture.slice(0, 6));
    new Inbox({ dir: t.dir, runsDir: t.runs, git }).poll(NOW);
    const before = t.recording().length;

    const again = new Inbox({ dir: t.dir, runsDir: t.runs, git });
    again.poll(NOW);
    expect(t.recording()).toHaveLength(before);
    t.write(fixture.slice(6));
    again.poll(NOW);
    const evs = t.recording();
    expect(evs.filter((e) => e.type === "argus" && e.subtype === "header")).toHaveLength(1);
    expect(evs.map((e) => e.seq)).toEqual(evs.map((_, i) => i + 1));
    const S = freshState();
    for (const e of evs) apply(S, e);
    expect(S.turns).toBe(1);
    expect(S.chat.at(-1)).toMatchObject({ kind: "answer" });
    expect(again.summaries().get(ID)).toMatchObject({ status: "closed" });
  });

  it("records a branch switched during a turn, and drops a finished day's file once read", () => {
    const t = setup();
    let branch = "main";
    const inbox = new Inbox({ dir: t.dir, runsDir: t.runs, git: () => ({ repo: "/home/user/shop", branch }) });
    t.write(fixture.slice(0, 4));
    inbox.poll(NOW);
    branch = "fix/cart";
    t.write(fixture.slice(4));
    inbox.poll(NOW);
    expect(inbox.summaries().get(ID)).toMatchObject({ branch: "fix/cart" });
    expect(existsSync(t.file)).toBe(true);
    inbox.poll(NOW + 24 * 3_600_000);
    expect(readdirSync(t.dir).filter((f) => f.endsWith(".jsonl"))).toEqual([]);
  });

  it("skips lines that are not hook calls", () => {
    const t = setup();
    const inbox = new Inbox({ dir: t.dir, runsDir: t.runs, git });
    t.write(["not json", '{"provider":"nobody","t":1,"payload":{"session_id":"x"}}', "{}"]);
    inbox.poll(NOW);
    expect(inbox.summaries().size).toBe(0);
  });

  it("lists watched sessions beside Argus's own, serves them to follow, and refuses to resume them", () => {
    const t = setup();
    const mgr = new SessionManager(
      { ...testConfig(t.runs), inboxDir: t.dir },
      fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }),
    );
    let ticks = 0;
    mgr.onFleet(() => ticks++);
    t.write(fixture.slice(0, 4));
    mgr.inbox.poll(NOW);
    expect(ticks).toBe(1);
    expect(mgr.list().map((s) => s.id)).toEqual([ID]);
    expect(mgr.inbox.get(ID)?.events.length).toBeGreaterThan(0);
    expect(() => mgr.resume(ID)).toThrow(/only be watched/);
    expect(() => mgr.fork(ID)).toThrow(/only be watched/);
    mgr.delete(ID);
    expect(mgr.list()).toEqual([]);
    mgr.closeAll();
  });
});

describe("the hook command", () => {
  const run = (input: string, env: Record<string, string>, provider = "claude") =>
    execFileSync(process.execPath, [HOOK, provider], { input, env: { ...process.env, ...env }, encoding: "utf8" });

  it("appends the payload as one line with the task it works on, and prints nothing", () => {
    const t = setup();
    const out = run(JSON.stringify({ session_id: "s1", hook_event_name: "Stop", big: "x".repeat(20_000) }), {
      ARGUS_INBOX: t.dir,
      ARGUS_TASK: "checkout",
    });
    expect(out).toBe("");
    const [name = ""] = readdirSync(t.dir).filter((f) => f.startsWith("claude-"));
    const [line] = readFileSync(join(t.dir, name), "utf8").trim().split("\n");
    const parsed = JSON.parse(line ?? "{}");
    expect(parsed).toMatchObject({ provider: "claude", task: "checkout", payload: { session_id: "s1" } });
    expect(parsed.payload.big.length).toBeLessThan(17_000);
  });

  it("exits quietly on input it cannot read, so it never fails the agent", () => {
    const t = setup();
    expect(run("not json", { ARGUS_INBOX: t.dir })).toBe("");
    expect(run("{}", { ARGUS_INBOX: t.dir }, "../evil")).toBe("");
    expect(readdirSync(t.dir)).toEqual([]);
  });
});

describe("installing Claude Code's hooks", () => {
  const mine = { hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] }, model: "opus" };

  it("adds one Argus hook per event after the user's own, and only once", () => {
    const once = withClaudeHooks(mine, "/argus/hook.ts") as { hooks: Record<string, unknown[]>; model: string };
    expect(Object.keys(once.hooks).sort()).toEqual([...CLAUDE_EVENTS].sort());
    expect(once.hooks.Stop).toHaveLength(2);
    expect(once.hooks.Stop?.[0]).toEqual(mine.hooks.Stop[0]);
    expect(once.model).toBe("opus");
    expect(JSON.stringify(once.hooks.PreToolUse)).toContain('"async":true');
    expect(withClaudeHooks(once, "/argus/hook.ts")).toEqual(once);
  });

  it("uninstalls to exactly what was there before", () => {
    expect(withoutClaudeHooks(withClaudeHooks(mine, "/argus/hook.ts"), "/argus/hook.ts")).toEqual(mine);
    expect(withoutClaudeHooks(withClaudeHooks({}, "/argus/hook.ts"), "/argus/hook.ts")).toEqual({});
  });

  it("writes a settings file from the command line and takes its hooks out again", () => {
    const t = setup();
    const file = join(t.runs, "settings.json");
    writeFileSync(file, JSON.stringify(mine));
    const cli = fileURLToPath(new URL("../src/hooks.ts", import.meta.url));
    execFileSync(process.execPath, [cli, "install", "claude", "--settings", file]);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).hooks)).toHaveLength(CLAUDE_EVENTS.length);
    execFileSync(process.execPath, [cli, "uninstall", "claude", "--settings", file]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(mine);
  });
});
