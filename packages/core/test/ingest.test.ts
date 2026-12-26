import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  freshIngest,
  freshState,
  type HookLine,
  hookSession,
  ingestHook,
  parseHookLine,
  resumeIngest,
} from "../src/index.ts";

// written from Claude Code's hook reference, not recorded from a run
const lines = readFileSync(fileURLToPath(new URL("../../../fixtures/hooks/claude.jsonl", import.meta.url)), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => parseHookLine(l) as HookLine);

const ID = "claude-11111111-2222-3333-4444-555555555555";

function ingest(list: HookLine[], st = freshIngest(ID)): AgentEvent[] {
  return list.flatMap((l) => ingestHook(l, st));
}
const states = (evs: AgentEvent[]) =>
  evs.filter((e) => e.type === "argus" && e.subtype === "session").map((e) => (e as { state: string }).state);

describe("hook lines", () => {
  it("names the session a line belongs to, and refuses what it cannot place", () => {
    expect(hookSession(lines[0] as HookLine)).toBe(ID);
    expect(hookSession({ provider: "claude", t: 0, payload: {} })).toBeNull();
    expect(hookSession({ provider: "nobody", t: 0, payload: { session_id: "x" } })).toBeNull();
    expect(hookSession({ provider: "claude", t: 0, payload: { session_id: "../../etc" } })).toBe("claude-.._.._etc");
    // Cursor running Claude Code's hooks: not a Claude Code session
    expect(
      hookSession({ provider: "claude", t: 0, payload: { session_id: "c1", cursor_version: "2026.08.11" } }),
    ).toBeNull();
    expect(parseHookLine("not json")).toBeNull();
    expect(parseHookLine('{"provider":"claude"}')).toBeNull();
  });
});

describe("a request a hook holds open", () => {
  const ask = "ask-7-ab";
  const line = (more: object) =>
    parseHookLine(
      JSON.stringify({
        provider: "codex",
        t: 1,
        payload: { session_id: "c", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: {} },
        ...more,
      }),
    ) as HookLine;

  it("is asked in the terminal once the hook lets it go", () => {
    const st = freshIngest("codex-c");
    // a hook on another machine can hold one too
    ingest([line({ ask, host: "build-box" })], st);
    expect(st.asks).toEqual([ask]);
    const after = ingest([line({ released: ask })], st);
    expect(after).toMatchObject([{ over: ask }, { state: "requires_action", asks: { tool: "Bash" } }]);
    expect((after[1] as { asks: object }).asks).not.toHaveProperty("id");
    expect(st).toMatchObject({ asks: [], status: "requires_action" });
  });

  it("is not asked again when it was over before the hook said so", () => {
    expect(ingest([line({ released: ask })])).toEqual([]);
  });
});

describe("Claude Code hooks", () => {
  const events = ingest(lines);

  it("opens the recording with who and where the session is", () => {
    expect(events[0]).toMatchObject({
      type: "argus",
      subtype: "header",
      session: ID,
      runtime: "hook",
      provider: "claude",
      origin: "external",
      cwd: "/home/user/shop",
      task: "fleet-p1",
    });
    expect(events[1]).toMatchObject({ type: "system", subtype: "init", model: "claude-opus-5" });
    expect(events.filter((e) => e.type === "argus" && e.subtype === "header")).toHaveLength(1);
  });

  it("follows the session from working to waiting on a permission, to done, to closed", () => {
    expect(states(events)).toEqual(["running", "requires_action", "running", "idle", "closed"]);
    // with all of the call it asks to make
    const wait = events.find((e) => e.type === "argus" && e.subtype === "session" && e.state === "requires_action");
    expect(wait).toMatchObject({ asks: { tool: expect.any(String), input: expect.any(Object) } });
  });

  it("draws like a session Argus ran: the prompt, each call with its result, and the answer", () => {
    const S = freshState();
    for (const e of events) apply(S, e);
    expect(S.turns).toBe(1);
    expect(S.prompt).toBe("Fix the failing cart test");
    const calls = [...S.workById.values()];
    // the Grep is a search, so it sits with the queries rather than the call cards
    expect(calls.map((w) => w.tool)).toEqual(["Bash", "Agent", "Edit"]);
    expect(calls[0]).toMatchObject({ status: "failed" });
    expect(calls[2]).toMatchObject({ status: "done" });
    expect(S.queries).toHaveLength(1);
    expect(S.chat.at(-1)).toMatchObject({
      kind: "answer",
      text: "Fixed: the cart total subtracted instead of adding.",
    });
    expect(S.phase).toBe("done");
  });

  it("puts a sub-agent's calls inside the Agent call that started it", () => {
    const grep = events.find((e) => e.type === "assistant" && JSON.stringify(e).includes('"toolu_03"')) as {
      parent_tool_use_id?: string;
    };
    expect(grep.parent_tool_use_id).toBe("toolu_02");
    const S = freshState();
    for (const e of events) apply(S, e);
    expect(S.queries[0]).toMatchObject({ scope: "toolu_02" });
  });

  it("gives a session first seen mid-turn a turn for its work", () => {
    const late = ingest(lines.slice(2, 4));
    expect(late.map((e) => `${e.type}/${(e as { subtype?: string }).subtype ?? ""}`).slice(0, 4)).toEqual([
      "argus/header",
      "system/init",
      "argus/turn",
      "argus/session",
    ]);
  });

  it("carries on after a restart without a second header or a repeated turn number", () => {
    const first = ingest(lines.slice(0, 4));
    const st = resumeIngest(ID, first);
    expect(st).toMatchObject({ started: true, turn: 1, status: "running" });
    const rest = ingest(lines.slice(13), st);
    expect(rest.some((e) => e.type === "argus" && e.subtype === "header")).toBe(false);
    expect(states(rest)).toEqual(["idle", "closed"]);
  });

  it("ignores hook events it does not know", () => {
    const st = resumeIngest(ID, events);
    expect(
      ingestHook({ provider: "claude", t: 1, payload: { session_id: "x", hook_event_name: "PreCompact" } }, st),
    ).toEqual([]);
  });
});
