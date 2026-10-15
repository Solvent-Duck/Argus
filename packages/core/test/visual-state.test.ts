import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  buildScene,
  freshState,
  type SceneNode,
  Timeline,
  tickKind,
  visualTrace,
} from "../src/index.ts";
import { sampleRun } from "./fixture.ts";

const call = (id: string, kind: string, input: Record<string, unknown>, t = 0): AgentEvent => ({
  type: "assistant",
  _t: t,
  message: { content: [{ type: "tool_use", id, name: `mcp__argus__present_${kind}`, input }] },
});
const result = (id: string, isError = false, t = 0): AgentEvent => ({
  type: "user",
  _t: t,
  message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok", is_error: isError }] },
});
const run = (...events: AgentEvent[]) => {
  const S = freshState();
  for (const ev of events) apply(S, ev);
  return S;
};

const callout = { id: "c", title: "Flat", tone: "finding", body: "Output was flat." };
const donut = {
  id: "d",
  title: "Mix",
  slices: [
    { label: "a", value: 1, ref: "https://a.example/x" },
    { label: "b", value: 2, ref: "https://b.example/y" },
    { label: "c", value: 3, ref: "https://a.example/x" },
  ],
};

describe("visuals in the sample run", () => {
  const S = run(...sampleRun());
  const scene = buildScene(S, Number.POSITIVE_INFINITY);

  it("shows each presented visual once, in order, and not as work", () => {
    expect(S.visuals.map((v) => v.id)).toEqual([
      "v:brent-eia-path",
      "v:xle-ytd",
      "v:brent-implied-change",
      "v:easy-gain-taken",
    ]);
    expect(S.visuals.map((v) => v.visual.kind)).toEqual(["bar", "metric", "metric", "callout"]);
    expect(S.work.some((w) => w.tool.includes("present"))).toBe(false);
    expect(S.pendingVisuals.size).toBe(0);
  });

  it("checks each visual's sources against what the agent did", () => {
    const levels = S.visuals.map((v) => visualTrace(S, v).summary?.level ?? null);
    expect(levels).toEqual(["read", "read", "computed", null]);
  });

  it("lays visuals out in the results lane, one linear column without overlap", () => {
    const vis = scene.nodes.filter((n): n is Extract<SceneNode, { type: "visual" }> => n.type === "visual");
    expect(vis).toHaveLength(4);
    expect(vis.every((n) => n.x === scene.lanes.results.x)).toBe(true);
    expect(scene.lanes.results.cols).toBe(1);
    for (const a of vis)
      for (const b of vis) if (a !== b) expect(a.y < b.y + b.h && b.y < a.y + a.h, `${a.id}/${b.id}`).toBe(false);
    expect(scene.byId.get("h:results")).toMatchObject({ type: "colhead", label: "Results" });
    const goal = scene.byId.get("goal");
    expect((goal?.x ?? 0) + (goal?.w ?? 0)).toBeGreaterThanOrEqual(Math.max(...vis.map((n) => n.x + n.w)));
    expect(scene.bounds.x1).toBeGreaterThan(scene.lanes.results.x);
  });

  it("draws an edge from each source or computation to its visual", () => {
    const edges = scene.edges.filter((e) => e.id.startsWith("e:vis:"));
    expect(edges.map((e) => e.id)).toEqual([
      "e:vis:v:brent-eia-path:https://www.eia.gov/outlooks/steo/archives/oct26.pdf",
      "e:vis:v:xle-ytd:https://www.etfcentral.com/compare-etfs/XLE-vs-FXN",
      "e:vis:v:brent-implied-change:tool:toolu_13",
    ]);
    expect(edges.every((e) => e.d.startsWith("M"))).toBe(true);
  });

  it("only animates visuals in from things that exist", () => {
    for (const n of scene.nodes)
      if (n.type === "visual" && n.from !== "cursor") expect(scene.byId.has(n.from ?? "")).toBe(true);
  });

  it("ticks visual calls as artifacts on the timeline", () => {
    const calls = sampleRun().filter((e) => JSON.stringify(e).includes('"name":"mcp__argus__present_'));
    expect(calls).toHaveLength(4);
    expect(calls.every((e) => tickKind(e) === "artifact")).toBe(true);
  });

  it("rewinds cleanly: no visuals before they were presented", () => {
    const tl = new Timeline();
    tl.load(sampleRun());
    tl.seek(tl.total);
    expect(tl.state.visuals).toHaveLength(4);
    tl.seek(tl.total * 0.5);
    expect(tl.state.visuals).toHaveLength(0);
    tl.seek(tl.total);
    expect(tl.state.visuals).toHaveLength(4);
  });
});

describe("visual lifecycle", () => {
  it("appears when the call succeeds, not when it is made", () => {
    const S = run(call("t1", "callout", callout));
    expect(S.visuals).toHaveLength(0);
    expect(S.pendingVisuals.size).toBe(1);
    apply(S, result("t1"));
    expect(S.visuals).toHaveLength(1);
    expect(S.pendingVisuals.size).toBe(0);
  });

  it("drops a call that failed or did not validate", () => {
    const failed = run(call("t1", "callout", callout), result("t1", true));
    expect(failed.visuals).toHaveLength(0);
    const bad = { id: "b", title: "x", categories: ["a", "b"], series: [{ name: "s", values: [1] }] };
    const invalid = run(call("t2", "bar", bad), result("t2"));
    expect(invalid.visuals).toHaveLength(0);
    expect(invalid.work).toHaveLength(0);
  });

  it("revises in place when an id is reused", () => {
    const S = run(
      call("t1", "callout", callout, 10),
      result("t1", false, 11),
      call("t2", "callout", { ...callout, title: "Flat, revised" }, 50),
      result("t2", false, 51),
    );
    expect(S.visuals).toHaveLength(1);
    expect(S.visuals[0]).toMatchObject({ rev: 1, t: 11 });
    expect(S.visuals[0]?.visual.title).toBe("Flat, revised");
    expect(buildScene(S, 100).byId.get("v:c")).toMatchObject({ type: "visual", rev: 1 });
  });

  it("calls a chart with no source untraced, but not a callout", () => {
    const S = run(
      call("t1", "metric", { id: "m", title: "Output", value: 13 }),
      result("t1"),
      call("t2", "callout", callout),
      result("t2"),
    );
    expect(S.visuals.map((v) => visualTrace(S, v).summary?.level ?? null)).toEqual(["untraced", null]);
  });

  it("is only as well sourced as its weakest reference", () => {
    const S = run(
      {
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "r1", name: "WebFetch", input: { url: "https://a.example/x" } }] },
      },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "r1", content: "text" }] } },
      call("t1", "donut", donut),
      result("t1"),
    );
    const sv = S.visuals[0];
    const trace = sv && visualTrace(S, sv);
    expect(trace?.refs.map((r) => r.trace.level)).toEqual(["read", "untraced"]);
    expect(trace?.summary).toMatchObject({ level: "untraced" });
    expect(trace?.summary?.text).toMatch(/^2 sources · weakest: untraced/);
    // only the source that was read gets an edge
    expect(buildScene(S, 0).edges.filter((e) => e.id.startsWith("e:vis:"))).toHaveLength(1);
  });

  it("leaves the scene of a run without visuals as it was", () => {
    const plain = sampleRun().filter((e) => {
      const s = JSON.stringify(e);
      return !s.includes("mcp__argus__present") && !s.includes("Shown on the canvas");
    });
    const scene = buildScene(run(...plain), Number.POSITIVE_INFINITY);
    expect(scene.nodes.some((n) => n.type === "visual")).toBe(false);
    expect(scene.nodes.some((n) => n.type === "figure")).toBe(true);
  });
});
