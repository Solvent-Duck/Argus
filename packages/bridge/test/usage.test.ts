import type { AgentEvent } from "@argus/core";
import { describe, expect, it } from "vitest";
import { finalUsage } from "../src/runtime/agent.ts";

const ev = (event: unknown, parent: string | null = null) =>
  ({ type: "stream_event", event, parent_tool_use_id: parent }) as unknown as AgentEvent;

describe("final usage from the partial-message stream", () => {
  it("keeps only each call's final output count, tied to its message id and scope", () => {
    const streaming = new Map<string, string>();
    const out = [
      ev({ type: "message_start", message: { id: "m1", usage: { output_tokens: 3 } } }),
      ev({ type: "content_block_delta", delta: { type: "text_delta", text: "hi" } }),
      ev({ type: "message_start", message: { id: "sub1" } }, "toolu_agent"),
      ev({ type: "message_delta", usage: { output_tokens: 40 } }, "toolu_agent"),
      ev({ type: "message_delta", usage: { output_tokens: 812 } }),
    ]
      .map((e) => finalUsage(e, streaming))
      .filter(Boolean);
    expect(out).toEqual([
      { type: "argus", subtype: "usage", message: "sub1", output: 40 },
      { type: "argus", subtype: "usage", message: "m1", output: 812 },
    ]);
  });
});
