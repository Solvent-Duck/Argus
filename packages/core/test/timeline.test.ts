import { describe, expect, it } from "vitest";
import { type AgentEvent, buildScene, Timeline } from "../src/index.ts";
import { sampleRun } from "./fixture.ts";

const snapshot = (tl: Timeline) =>
  JSON.stringify(buildScene(tl.state, tl.vt), (_k, v) => (v instanceof Map ? undefined : v));

describe("Timeline", () => {
  it("is deterministic: any seek order lands on the same scene", () => {
    const events = sampleRun();
    const tl = new Timeline();
    tl.load(events);
    const times = [0, tl.total * 0.25, tl.total * 0.5, tl.total * 0.8, tl.total];
    const forward = times.map((t) => {
      tl.seek(t);
      return snapshot(tl);
    });
    // scramble: jump around, including backwards across checkpoints
    for (const i of [4, 1, 3, 0, 2]) {
      const fresh = new Timeline();
      fresh.load(events);
      fresh.seek(tl.total);
      fresh.seek(times[i] as number);
      expect(snapshot(fresh)).toBe(forward[i]);
    }
  });

  it("rewinds across checkpoints on long runs", () => {
    const many: AgentEvent[] = Array.from({ length: 300 }, (_, i) => ({
      type: "assistant",
      _t: i * 10,
      message: { content: [{ type: "tool_use", id: `t${i}`, name: "WebSearch", input: { query: `q${i}` } }] },
    }));
    const tl = new Timeline();
    tl.load(many);
    tl.seek(tl.total);
    expect(tl.state.queries).toHaveLength(300);
    tl.seek(1000);
    expect(tl.state.queries).toHaveLength(101);
    tl.seek(5);
    expect(tl.state.queries).toHaveLength(1);
  });

  it("spaces untimed events evenly", () => {
    const tl = new Timeline();
    tl.load([
      { type: "system", subtype: "init" },
      { type: "result", result: "ok" },
    ]);
    expect(tl.total).toBe(600);
  });

  it("appends live events", () => {
    const tl = new Timeline();
    tl.append({ type: "canvas", subtype: "prompt", text: "hi", _t: 0 });
    tl.append({ type: "result", result: "done", _t: 50 });
    expect(tl.vt).toBe(50);
    expect(tl.state.phase).toBe("done");
  });
});
