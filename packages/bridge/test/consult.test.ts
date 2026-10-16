import { type AgentEvent, CONSULT_TOOL, WorkspaceTimeline } from "@argus/core";
import { describe, expect, it } from "vitest";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import type { Workspace } from "../src/runtime/workspace.ts";
import { testConfig, tmpRuns, waitFor } from "./helpers.ts";

const say = (text: string, t: number): AgentEvent[] => [
  { type: "assistant", message: { content: [{ type: "text", text }] }, _t: t },
  { type: "result", subtype: "success", is_error: false, result: text, _t: t + 1 },
];

/** Recordings by name; a turn plays the one named in its text, else `answer`. */
const SCENARIOS: Record<string, AgentEvent[]> = {
  answer: [{ type: "system", subtype: "init", model: "fake", session_id: "s-answer", _t: 0 }, ...say("42.", 5)],
  // asks Researcher, then answers with what came back
  "ask-researcher": [
    { type: "system", subtype: "init", model: "fake", session_id: "s-ask", _t: 0 },
    {
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "tu_k1",
            name: CONSULT_TOOL,
            input: { agent: "Researcher", question: "What is it?" },
          },
        ],
      },
      _t: 5,
    },
    {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "tu_k1", content: "(recorded)" }] },
      _t: 6,
    },
    ...say("Researcher says 42.", 10),
  ],
  // never gets anywhere in a test's lifetime
  slow: [{ type: "system", subtype: "init", model: "fake", session_id: "s-slow", _t: 0 }, ...say("Late.", 10_000_000)],
};

const team = (prompt: string, agents = ["claude", "researcher", "analyst", "reviewer"]) => {
  const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime(SCENARIOS, { speed: 1000 }));
  return mgr.create(prompt, {}, [], { agents });
};
const ofType = (ws: Workspace, subtype: string) =>
  ws.events.filter((e) => e.type === "argus" && e.subtype === subtype) as (AgentEvent & Record<string, unknown>)[];

describe("consults", () => {
  it("asks a teammate, nests its answer under the consult, and hands the answer back", async () => {
    const ws = team("ask-researcher please");
    await waitFor(() => ws.status === "idle" && ofType(ws, "consult_reply").length === 1);

    const [consult] = ofType(ws, "consult");
    expect(consult).toMatchObject({
      id: "claude.k1",
      from: "claude",
      to: "researcher",
      depth: 1,
      tool_use_id: "tu_k1",
    });
    expect(consult?.question).toBe("What is it?");
    const [reply] = ofType(ws, "consult_reply");
    expect(reply).toMatchObject({ id: "claude.k1", from: "researcher", text: "42.", status: "replied" });

    // Researcher's turn carries the consult as its thread; the asker gets the live answer, not the recorded one
    const turn = ws.events.find((e) => e.agent === "researcher" && e.type === "argus" && e.subtype === "turn");
    expect(turn?.thread).toBe("claude.k1");
    expect(String((turn as { text?: string }).text)).toContain("Claude, your teammate, asks you:");
    const toolResult = ws.events.find(
      (e) =>
        e.agent === "claude" &&
        e.type === "user" &&
        JSON.stringify((e as { message?: unknown }).message).includes("tu_k1"),
    );
    expect(JSON.stringify(toolResult)).toContain("42.");
    expect(JSON.stringify(toolResult)).not.toContain("(recorded)");

    // replayed, the answering turn stays out of the shared thread and the consult reads as replied
    const tl = new WorkspaceTimeline();
    tl.load(ws.events);
    tl.seek(tl.total);
    expect(tl.thread().some((x) => x.agent === "researcher")).toBe(false);
    expect(tl.consults[0]).toMatchObject({ status: "replied", toolUseId: "tu_k1", depth: 1 });
    expect(tl.peek("researcher").state.threads.get("claude.k1")).toBe(1);
    ws.close();
  });

  it("refuses an unknown teammate, and the agent itself", async () => {
    const ws = team("hello");
    await expect(ws.consult("claude", "Nobody", "Hi?")).rejects.toThrow(/no teammate called "Nobody"/);
    await expect(ws.consult("claude", "claude", "Hi?")).rejects.toThrow(/That is you/);
    ws.close();
  });

  it("refuses a consult that would deadlock", async () => {
    const ws = team("hello");
    const pending = ws.consult("claude", "researcher", "slow one");
    await expect(ws.consult("researcher", "Claude", "And you?")).rejects.toThrow(/waiting on an answer from you/);
    ws.close();
    await expect(pending).resolves.toMatchObject({ status: "cancelled" });
  });

  it("goes two levels deep and no further", async () => {
    const ws = team("hello");
    const a = ws.consult("claude", "researcher", "slow one");
    const b = ws.consult("researcher", "analyst", "slow two");
    await waitFor(() => ofType(ws, "consult").length === 2);
    expect(ofType(ws, "consult")[1]?.depth).toBe(2);
    await expect(ws.consult("analyst", "reviewer", "slow three")).rejects.toThrow(/can't pass it further on/);
    ws.close();
    await Promise.all([a, b]);
  });

  it("limits consults per turn", async () => {
    const ws = team("hello");
    const open = [1, 2, 3].map((i) => ws.consult("claude", "analyst", `slow ${i}`));
    await expect(ws.consult("claude", "analyst", "slow 4")).rejects.toThrow(/3 times this turn/);
    ws.close();
    await Promise.all(open);
  });

  it("times out, and withdraws the question from the teammate", async () => {
    const ws = team("hello");
    ws.consultTimeoutMs = 50;
    const r = await ws.consult("claude", "researcher", "slow one");
    expect(r).toMatchObject({ status: "timeout", text: "Researcher did not answer in time." });
    expect(ofType(ws, "consult_reply")[0]).toMatchObject({ status: "timeout" });
    // the teammate's turn on it was stopped
    await waitFor(() => ws.events.some((e) => e.agent === "researcher" && e.type === "result"));
    ws.close();
  });

  it("is withdrawn when the asking call is aborted or the asker is stopped", async () => {
    const ws = team("hello");
    const ctl = new AbortController();
    const aborted = ws.consult("claude", "researcher", "slow one", ctl.signal);
    ctl.abort();
    await expect(aborted).resolves.toMatchObject({ status: "cancelled" });

    const stopped = ws.consult("analyst", "reviewer", "slow two");
    await ws.interrupt("analyst");
    await expect(stopped).resolves.toMatchObject({ status: "cancelled" });
    ws.close();
  });

  it("tells a lone agent it has no teammates to ask", async () => {
    const solo = team("hello", ["claude"]);
    await expect(solo.consult("claude", "researcher", "Hi?")).rejects.toThrow(/Your teammates: none/);
    solo.close();
  });
});
