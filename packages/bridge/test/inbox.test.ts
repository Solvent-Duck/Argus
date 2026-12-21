import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentEvent, apply, freshState, parseJsonl } from "@argus/core";
import { describe, expect, it } from "vitest";
import { HOOK_PROVIDERS, type HookProvider } from "../src/hooks.ts";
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

  it("answers only where a provider reads silence as a decision, and still answers when it cannot report", () => {
    const t = setup();
    const env = { ARGUS_INBOX: t.dir };
    const arg = (provider: string, reply: string, input: string) =>
      execFileSync(process.execPath, [HOOK, provider, reply], {
        input,
        env: { ...process.env, ...env },
        encoding: "utf8",
      });
    expect(arg("cursor", "continue", '{"conversation_id":"c","hook_event_name":"beforeSubmitPrompt"}')).toBe(
      '{"continue":true}',
    );
    expect(arg("antigravity", "object", "not json")).toBe("{}");
    expect(arg("claude", "anything-else", "{}")).toBe("");
  });

  it("tells the agents a session starts who started them, and reports its own parent", () => {
    const t = setup();
    const envFile = join(t.runs, "claude-env");
    writeFileSync(envFile, "");
    const start = JSON.stringify({ session_id: "abc 1", hook_event_name: "SessionStart" });
    // a Claude Code session started by another: it reports that parent, and names itself for its own children
    run(start, { ARGUS_INBOX: t.dir, CLAUDE_ENV_FILE: envFile, ARGUS_PARENT: "claude-lead", ARGUS_HOSTED: "" });
    expect(readFileSync(envFile, "utf8")).toBe("export ARGUS_PARENT='claude-abc_1'\nexport ARGUS_HOSTED=''\n");
    const [name = ""] = readdirSync(t.dir).filter((f) => f.startsWith("claude-"));
    expect(JSON.parse(readFileSync(join(t.dir, name), "utf8").trim())).toMatchObject({ parent: "claude-lead" });

    // only the session's start writes it
    run(JSON.stringify({ session_id: "abc 1", hook_event_name: "Stop" }), {
      ARGUS_INBOX: t.dir,
      CLAUDE_ENV_FILE: envFile,
    });
    expect(readFileSync(envFile, "utf8").split("\n").filter(Boolean)).toHaveLength(2);

    // a session Argus hosts stays out of the inbox, but its children are told the Argus session started them
    const hosted = setup();
    const hostedEnv = join(hosted.runs, "claude-env");
    writeFileSync(hostedEnv, "");
    run(start, {
      ARGUS_INBOX: hosted.dir,
      CLAUDE_ENV_FILE: hostedEnv,
      ARGUS_HOSTED: "1",
      ARGUS_SESSION: "2026-12-21T18-01-47",
    });
    expect(readdirSync(hosted.dir)).toEqual([]);
    expect(readFileSync(hostedEnv, "utf8")).toContain("export ARGUS_PARENT='2026-12-21T18-01-47'");

    // Cursor takes it from the session-start hook's reply
    const cursor = execFileSync(process.execPath, [HOOK, "cursor", "session-env"], {
      input: JSON.stringify({ conversation_id: "conv-9", hook_event_name: "sessionStart" }),
      env: { ...process.env, ARGUS_INBOX: t.dir, ARGUS_HOSTED: "" },
      encoding: "utf8",
    });
    expect(JSON.parse(cursor)).toEqual({ env: { ARGUS_PARENT: "cursor-conv-9", ARGUS_HOSTED: "" } });
  });

  it("exits quietly on input it cannot read, so it never fails the agent", () => {
    const t = setup();
    expect(run("not json", { ARGUS_INBOX: t.dir })).toBe("");
    expect(run("{}", { ARGUS_INBOX: t.dir }, "../evil")).toBe("");
    expect(readdirSync(t.dir)).toEqual([]);
  });
});

describe("installing hooks", () => {
  const at = (name: string) => HOOK_PROVIDERS[name] as HookProvider;
  const HOOK = "/argus/hook.ts";

  it("adds one Argus hook per event after the user's own, and only once", () => {
    const mine = { hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] }, model: "opus" };
    const claude = at("claude");
    const once = claude.with(mine, HOOK) as { hooks: Record<string, unknown[]>; model: string };
    expect(Object.keys(once.hooks).sort()).toEqual([...claude.events].sort());
    expect(once.hooks.Stop).toHaveLength(2);
    expect(once.hooks.Stop?.[0]).toEqual(mine.hooks.Stop[0]);
    expect(once.model).toBe("opus");
    expect(JSON.stringify(once.hooks.PreToolUse)).toContain('"async":true');
    expect(claude.with(once, HOOK)).toEqual(once);
    expect(claude.without(once, HOOK)).toEqual(mine);
    expect(claude.without(claude.with({}, HOOK), HOOK)).toEqual({});
  });

  it("gives Codex the events its CLI knows, in Claude Code's shape", () => {
    const codex = at("codex");
    const added = codex.with({}, HOOK) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
    expect(Object.keys(added.hooks).sort()).toEqual([...codex.events].sort());
    expect(added.hooks.PreToolUse?.[0]?.hooks[0]?.command).toBe('node "/argus/hook.ts" codex');
    expect(codex.file({ CODEX_HOME: "/x" })).toBe("/x/hooks.json");
    expect(codex.without(added, HOOK)).toEqual({});
  });

  it("gives Cursor only hooks that report, with the one answer its prompt hook needs", () => {
    const cursor = at("cursor");
    const mine = { version: 1, hooks: { stop: [{ command: "./hooks/notify.sh" }] } };
    const added = cursor.with(mine, HOOK) as { version: number; hooks: Record<string, { command: string }[]> };
    expect(added.version).toBe(1);
    // none of the hooks that decide whether a tool call, a shell command or a file read may happen
    expect(Object.keys(added.hooks).filter((e) => /^(pre|before)(Tool|Shell|MCP|Read|Tab)/.test(e))).toEqual([]);
    expect(added.hooks.beforeSubmitPrompt?.[0]?.command).toBe('node "/argus/hook.ts" cursor continue');
    expect(added.hooks.postToolUse?.[0]?.command).toBe('node "/argus/hook.ts" cursor');
    expect(added.hooks.sessionStart?.[0]?.command).toBe('node "/argus/hook.ts" cursor session-env');
    expect(added.hooks.stop).toHaveLength(2);
    expect(cursor.with(added, HOOK)).toEqual(added);
    expect(cursor.without(added, HOOK)).toEqual(mine);
  });

  it("gives Antigravity one named set of hooks that answer with an empty object", () => {
    const ag = at("antigravity");
    const mine = { lint: { PostToolUse: [{ matcher: "edit_file", hooks: [{ command: "eslint" }] }] } };
    const added = ag.with(mine, HOOK) as Record<string, Record<string, unknown[]>>;
    expect(Object.keys(added)).toEqual(["lint", "argus"]);
    expect(Object.keys(added.argus ?? {}).sort()).toEqual([...ag.events].sort());
    expect(JSON.stringify(added.argus)).toContain("antigravity object");
    expect(ag.without(added, HOOK)).toEqual(mine);
    // a set named argus that is not ours stays
    const theirs = { argus: { Stop: [{ command: "other" }] } };
    expect(ag.without(theirs, HOOK)).toEqual(theirs);
  });

  it("writes a settings file from the command line and takes its hooks out again", () => {
    const t = setup();
    const mine = { hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } };
    const file = join(t.runs, "settings.json");
    writeFileSync(file, JSON.stringify(mine));
    const cli = fileURLToPath(new URL("../src/hooks.ts", import.meta.url));
    execFileSync(process.execPath, [cli, "install", "claude", "--settings", file]);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).hooks)).toHaveLength(at("claude").events.length);
    execFileSync(process.execPath, [cli, "uninstall", "claude", "--settings", file]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(mine);
  });
});
