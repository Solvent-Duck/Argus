import { describe, expect, it } from "vitest";
import { type AgentEvent, apply, buildScene, freshState } from "../src/index.ts";

const turn = (n: number, t: number): AgentEvent => ({ type: "argus", subtype: "turn", turn: n, text: `q${n}`, _t: t });
const use = (id: string, name: string, t: number): AgentEvent => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id, name, input: { command: "ls" } }] },
  _t: t,
});
const run = (events: AgentEvent[]) => {
  const S = freshState();
  for (const ev of events) apply(S, ev);
  return S;
};

describe("session polish", () => {
  it("keeps the latest rate limit", () => {
    const S = run([
      {
        type: "rate_limit_event",
        rate_limit_info: {
          status: "allowed_warning",
          resetsAt: 1_800_000_000,
          utilization: 0.91,
          rateLimitType: "five_hour",
        },
      },
    ]);
    expect(S.rateLimit).toEqual({
      status: "allowed_warning",
      resetsAt: 1_800_000_000,
      utilization: 0.91,
      type: "five_hour",
    });
    apply(S, { type: "rate_limit_event", rate_limit_info: { status: "allowed" } });
    expect(S.rateLimit?.status).toBe("allowed");
  });

  it("collects prompt suggestions, and clears them when the next turn starts", () => {
    const S = run([
      turn(1, 0),
      { type: "prompt_suggestion", suggestion: "What about the bear case?" },
      { type: "prompt_suggestion", suggestion: "What about the bear case?" },
      { type: "prompt_suggestion", suggestion: "Compare with 2025" },
    ]);
    expect(S.suggestions).toEqual(["What about the bear case?", "Compare with 2025"]);
    apply(S, turn(2, 10));
    expect(S.suggestions).toEqual([]);
  });

  it("draws a compaction as a divider among the calls and a marker in the chat", () => {
    const S = run([
      turn(1, 0),
      use("a", "Bash", 10),
      {
        type: "system",
        subtype: "compact_boundary",
        compact_metadata: { trigger: "auto", pre_tokens: 154000, post_tokens: 21000 },
        _t: 20,
      },
      use("b", "Bash", 30),
    ]);
    expect(S.chat.at(-1)).toMatchObject({
      kind: "marker",
      text: "Context compacted automatically · 154k → 21k tokens",
    });
    const scene = buildScene(S, Number.POSITIVE_INFINITY);
    const order = scene.nodes.filter((n) => n.type === "call" || n.type === "marker").sort((x, y) => x.y - y.y);
    expect(order.map((n) => n.id)).toEqual(["w:a", "m:0", "w:b"]);
  });

  it("ticks hooks on the call they ran around", () => {
    const S = run([
      turn(1, 0),
      use("a", "Bash", 10),
      { type: "system", subtype: "hook_started", hook_id: "h1", hook_name: "lint", hook_event: "PostToolUse", _t: 11 },
      {
        type: "system",
        subtype: "hook_response",
        hook_id: "h1",
        hook_name: "lint",
        hook_event: "PostToolUse",
        outcome: "error",
        output: "",
        stdout: "",
        stderr: "x",
        _t: 12,
      },
    ]);
    expect(S.workById.get("w:a")?.hooks).toEqual([{ name: "lint", event: "PostToolUse", outcome: "error" }]);
    const node = buildScene(S, Number.POSITIVE_INFINITY).byId.get("w:a");
    expect(node).toMatchObject({ hooks: [{ outcome: "error" }] });
  });

  it("names and tags a session, and marks where it was resumed", () => {
    const S = run([
      turn(1, 0),
      { type: "argus", subtype: "meta", title: "Brent outlook", _t: 5 },
      { type: "argus", subtype: "meta", tags: ["oil"], _t: 6 },
      { type: "argus", subtype: "resumed", from: "s1", fork: true, _t: 7 },
      { type: "argus", subtype: "partial", message: "m", text: "typing", _t: 8 },
    ]);
    expect(S).toMatchObject({ title: "Brent outlook", tags: ["oil"] });
    expect(S.chat.at(-1)).toMatchObject({ kind: "marker", text: "Forked from s1" });
    expect(S.chat.some((m) => "text" in m && m.text === "typing")).toBe(false);
  });

  it("puts the cost on the goal", () => {
    const S = run([turn(1, 0), { type: "result", subtype: "success", result: "ok", total_cost_usd: 0.42, _t: 10 }]);
    expect(buildScene(S, Number.POSITIVE_INFINITY).byId.get("goal")).toMatchObject({ usage: { costUsd: 0.42 } });
  });
});
