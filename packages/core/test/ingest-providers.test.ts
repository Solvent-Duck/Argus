import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  describeTool,
  freshIngest,
  freshState,
  type HookLine,
  hookSession,
  ingestHook,
  parseHookLine,
  type RunState,
  resumeIngest,
} from "../src/index.ts";

// Each fixture is written from that provider's hook reference, not recorded from a run.
function fixture(provider: string): HookLine[] {
  return readFileSync(fileURLToPath(new URL(`../../../fixtures/hooks/${provider}.jsonl`, import.meta.url)), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => parseHookLine(l) as HookLine);
}
function ingest(lines: HookLine[]): { events: AgentEvent[]; S: RunState } {
  const st = freshIngest(hookSession(lines[0] as HookLine) ?? "");
  const events = lines.flatMap((l) => ingestHook(l, st));
  const S = freshState();
  for (const e of events) apply(S, e);
  return { events, S };
}
const states = (evs: AgentEvent[]) =>
  evs.filter((e) => e.type === "argus" && e.subtype === "session").map((e) => (e as { state: string }).state);
const calls = (S: RunState) => [...S.workById.values()].map((w) => `${w.tool}:${w.label}:${w.status}`);

describe("Codex hooks", () => {
  const lines = fixture("codex");
  const { events, S } = ingest(lines);

  it("opens as a Codex session and follows it to its answer", () => {
    expect(hookSession(lines[0] as HookLine)).toBe("codex-0199aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee");
    expect(events[0]).toMatchObject({
      subtype: "header",
      provider: "codex",
      origin: "external",
      cwd: "/home/user/shop",
    });
    expect(states(events)).toEqual(["running", "requires_action", "running", "idle"]);
    expect(S.prompt).toBe("Fix the failing cart test");
    expect(S.chat.at(-1)).toMatchObject({
      kind: "answer",
      text: "Fixed: the cart total subtracted instead of adding.",
    });
  });

  it("draws its own tools as the cards Claude Code's get", () => {
    expect(calls(S)).toEqual([
      "TodoWrite:Plan:done",
      "Bash:npm test:done",
      "Agent:explorer: Find where the cart total is computed:done",
      "Bash:rg cartTotal:done",
      "apply_patch:Edit cart.ts:done",
    ]);
    const plan = [...S.workById.values()][0];
    expect(plan?.extra).toMatchObject({ type: "todos", items: [{ text: "Run the tests" }, { text: "Fix the total" }] });
    const patch = [...S.workById.values()].at(-1);
    expect(patch).toMatchObject({ kind: "effect", extra: { type: "diff", file: "src/cart.ts", added: 2, removed: 1 } });
  });

  it("nests a sub-agent's calls in the call that spawned it", () => {
    expect([...S.workById.values()].find((w) => w.label === "rg cartTotal")).toMatchObject({ scope: "call_2" });
  });
});

describe("Cursor hooks", () => {
  const lines = fixture("cursor");
  const { events, S } = ingest(lines);

  it("keys the session by conversation and takes its folder from the workspace", () => {
    expect(hookSession(lines[0] as HookLine)).toBe("cursor-conv-1234");
    expect(events[0]).toMatchObject({ subtype: "header", provider: "cursor", cwd: "/home/user/shop" });
    expect(states(events)).toEqual(["running", "idle", "closed"]);
  });

  it("draws each finished call with its result, under Claude Code's names where they match", () => {
    expect(calls(S)).toEqual(["Bash:npm test:failed", "Write:Write cart.ts:failed", "Delete:Delete:done"]);
    expect([...S.workById.values()][0]?.out).toBe("FAIL cart.test.ts > totals the cart");
    // the read is a source, not a call card
    expect(S.sources.map((s) => s.title || s.url)).toHaveLength(1);
    // a tool with no Claude Code equivalent is drawn by what sort of call it is
    expect([...S.workById.values()].at(-1)).toMatchObject({ kind: "effect" });
  });

  it("ends a headless run, which reports no prompt or stop, when its session ends", () => {
    // what `cursor-agent -p` really sends: the session, each finished call, and the session ending
    const headless = lines.filter((l) =>
      ["sessionStart", "postToolUse", "sessionEnd"].includes(String(l.payload.hook_event_name)),
    );
    const run = ingest(headless);
    expect(states(run.events)).toEqual(["running", "closed"]);
    expect(run.events.filter((e) => e.type === "result")).toHaveLength(1);
    expect(run.S.turns).toBe(1);
    expect(run.S.phase).toBe("done");
    expect(run.S.sources).toHaveLength(1);
  });

  it("takes the answer from what the agent said last", () => {
    expect(S.chat.at(-1)).toMatchObject({
      kind: "answer",
      text: "Fixed: the cart total subtracted instead of adding.",
    });
    expect(S.phase).toBe("done");
  });
});

describe("Antigravity hooks", () => {
  const lines = fixture("antigravity");
  const { events, S } = ingest(lines);

  it("folds a sub-agent's conversation into the session it descends from", () => {
    expect(new Set(lines.map(hookSession))).toEqual(new Set(["antigravity-ag-root"]));
    expect(events[0]).toMatchObject({ subtype: "header", provider: "antigravity", cwd: "/home/user/shop" });
    expect(S.sources).toHaveLength(1);
    expect(S.sources[0]).toMatchObject({ scope: "s2" });
  });

  it("starts a turn for a new prompt, not for every invocation", () => {
    const turns = events.filter((e) => e.type === "argus" && e.subtype === "turn") as unknown as { text: string }[];
    expect(turns.map((t) => t.text)).toEqual(["Fix the failing cart test", "Now run the tests again"]);
    expect(states(events)).toEqual(["running", "idle", "running"]);
  });

  it("draws its tools as the cards Claude Code's get", () => {
    expect(calls(S)).toEqual([
      "Bash:Run the tests:failed",
      "Agent:Sub-agent: explorer:done",
      "Edit:Edit cart.ts:done",
      "mcp__linear__create_issue:create issue:done",
    ]);
  });

  it("carries on after a restart without repeating the turn", () => {
    const st = resumeIngest("antigravity-ag-root", ingest(lines.slice(0, 3)).events);
    expect(st).toMatchObject({ started: true, turn: 1, prompt: "Fix the failing cart test", status: "running" });
    expect(ingestHook(lines[4] as HookLine, st).filter((e) => e.type === "argus")).toEqual([]);
  });
});

describe("tool kind hints", () => {
  it("pick the card for a tool the registry does not know, and never override one it does", () => {
    expect(describeTool("Delete", { path: "a.ts" }, undefined, "edit")).toMatchObject({ role: "call", kind: "effect" });
    expect(describeTool("ponder", {}, undefined, "think")).toMatchObject({ kind: "meta" });
    expect(describeTool("ponder", {})).toMatchObject({ kind: "compute" });
    expect(describeTool("Read", { file_path: "a.ts" }, undefined, "edit")).toMatchObject({ role: "read" });
  });
});
