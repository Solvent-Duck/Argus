import { describe, expect, it } from "vitest";
import { buildScene, Timeline } from "../src/index.ts";
import { sampleRun } from "./fixture.ts";

const snapshot = (tl: Timeline) =>
  JSON.stringify(buildScene(tl.state, tl.vt), (_k, v) => (v instanceof Map ? undefined : v));

describe("Timeline", () => {
  it("reaches the same scene in steps as in one go", () => {
    const steps = new Timeline();
    steps.load(sampleRun());
    for (const f of [0, 0.25, 0.5, 0.8, 1]) {
      steps.seek(steps.total * f);
      const once = new Timeline();
      once.load(sampleRun());
      once.seek(once.total * f);
      expect(snapshot(steps)).toBe(snapshot(once));
    }
  });

  it("only moves forward", () => {
    const tl = new Timeline();
    tl.load(sampleRun());
    tl.seek(tl.total);
    expect(tl.seek(0)).toBe(false);
    expect(tl.vt).toBe(tl.total);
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
