import { describe, expect, it } from "vitest";
import { type AgentEvent, apply, estimateTokens, freshState } from "../src/index.ts";

const call = (id: string, context: number, blocks: unknown[]): AgentEvent =>
  ({
    type: "assistant",
    message: {
      id,
      content: blocks,
      usage: { input_tokens: 2, cache_read_input_tokens: context - 2, output_tokens: 5 },
    },
  }) as AgentEvent;
const search = (id: string, query: string) => ({ type: "tool_use", id, name: "WebSearch", input: { query } });
const fetchUrl = (id: string, url: string) => ({ type: "tool_use", id, name: "WebFetch", input: { url, prompt: "x" } });
const result = (id: string, text: string): AgentEvent =>
  ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] } }) as AgentEvent;
const usage = (message: string, output: number): AgentEvent =>
  ({ type: "argus", subtype: "usage", message, output }) as AgentEvent;

describe("token accounting", () => {
  it("estimates a result at four characters a token until the next call measures it", () => {
    const S = freshState();
    apply(S, { type: "argus", subtype: "turn", turn: 1, text: "q" } as AgentEvent);
    apply(S, call("m1", 1000, [search("s1", "oil")]));
    apply(S, result("s1", "x".repeat(400)));
    expect(S.queries[0]?.tokens).toBe(estimateTokens("x".repeat(400)));
  });

  it("splits the next call's context growth between the results by size, less the previous output", () => {
    const S = freshState();
    apply(S, { type: "argus", subtype: "turn", turn: 1, text: "q" } as AgentEvent);
    apply(S, call("m1", 1000, [{ type: "thinking", thinking: "plan" }, fetchUrl("f1", "https://a.com/x")]));
    apply(S, call("m1", 1000, [fetchUrl("f2", "https://b.com/y")]));
    apply(S, usage("m1", 200));
    apply(S, result("f1", "a".repeat(3000)));
    apply(S, result("f2", "b".repeat(1000)));
    // context grew 4200: 200 was m1's own output, 4000 came from the two pages, 3:1
    apply(S, call("m2", 5200, [{ type: "text", text: "done" }]));
    expect(S.srcByUrl.get("https://a.com/x")?.tokens).toBe(3000);
    expect(S.srcByUrl.get("https://b.com/y")?.tokens).toBe(1000);
    expect(S.thoughts[0]?.tokens).toBe(200);
    expect(S.tokens.output).toBe(200);
    expect(S.tokens.context).toBe(5200);
  });

  it("keeps estimates when per-call output is unknown, and takes the run total from the result", () => {
    const S = freshState();
    apply(S, { type: "argus", subtype: "turn", turn: 1, text: "q" } as AgentEvent);
    apply(S, call("m1", 1000, [search("s1", "oil")]));
    apply(S, result("s1", "x".repeat(800)));
    apply(S, call("m2", 9000, [{ type: "text", text: "done" }]));
    expect(S.queries[0]?.tokens).toBe(200);
    apply(S, { type: "result", result: "done", usage: { output_tokens: 1234 } } as AgentEvent);
    expect(S.tokens.output).toBe(1234);
  });
});
