import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  buildScene,
  FRAME,
  freshState,
  LANE,
  type RunState,
  type SceneNode,
  scopeChain,
  Timeline,
} from "../src/index.ts";
import { loadSession } from "./fixture.ts";

const A = "toolu_agent_explore";
const N = "toolu_agent_nested";
const B = "toolu_agent_bg";

const run = (events: AgentEvent[]) => {
  const S = freshState();
  for (const ev of events) apply(S, ev);
  return S;
};
const frameOf = (nodes: SceneNode[], id: string) => {
  const n = nodes.find((x) => x.id === `w:${id}`);
  if (n?.type !== "call" || !n.frame) throw new Error(`no frame for ${id}`);
  return n as Extract<SceneNode, { type: "call" }> & {
    frame: NonNullable<Extract<SceneNode, { type: "call" }>["frame"]>;
  };
};
const inside = (outer: SceneNode, inner: SceneNode) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.w <= outer.x + outer.w &&
  inner.y + inner.h <= outer.y + outer.h;

describe("sub-agent tasks", () => {
  const S = run(loadSession("subagents"));

  it("tracks each sub-agent with its depth, parent, task id, usage and outcome", () => {
    expect(S.tasks.get(A)).toMatchObject({
      taskId: "task_explore",
      agentType: "Explore",
      parent: "main",
      depth: 1,
      status: "completed",
      background: false,
      usage: { tokens: 16400, toolUses: 4 },
      summary: "CATL leads; BYD and LGES follow",
    });
    expect(S.tasks.get(N)).toMatchObject({ parent: A, depth: 2, status: "completed", taskId: "task_nested" });
    expect(S.tasks.get(B)).toMatchObject({ background: true, status: "completed", taskId: "task_bg" });
    expect(S.taskIds.get("task_bg")).toBe(B);
    expect(scopeChain(S, N)).toEqual([N, A]);
  });

  it("keeps a background sub-agent running after its call returns, until its notification", () => {
    const evs = loadSession("subagents");
    const at = evs.findIndex(
      (e) => e.type === "system" && e.subtype === "task_notification" && e.task_id === "task_bg",
    );
    const mid = run(evs.slice(0, at));
    expect(mid.workById.get(`w:${B}`)?.status).toBe("done");
    expect(mid.tasks.get(B)).toMatchObject({ status: "running", lastTool: "WebSearch", summary: "Found two outlooks" });
  });

  it("records a stopped task, and fails the card of a foreground one", () => {
    const S2 = freshState();
    apply(S2, {
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "ag", name: "Agent", input: { description: "x" } }] },
      _t: 0,
    });
    apply(S2, { type: "system", subtype: "task_started", task_id: "t1", tool_use_id: "ag", description: "x", _t: 1 });
    apply(S2, {
      type: "system",
      subtype: "task_notification",
      task_id: "t1",
      status: "stopped",
      summary: "",
      output_file: "",
      _t: 2,
    });
    expect(S2.tasks.get("ag")?.status).toBe("stopped");
    expect(S2.workById.get("w:ag")?.status).toBe("failed");
  });

  it("tracks background work that is not a sub-agent on its own call", () => {
    const S2 = freshState();
    apply(S2, {
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", id: "sh", name: "Bash", input: { command: "sleep 60", run_in_background: true } },
        ],
      },
      _t: 0,
    });
    apply(S2, {
      type: "system",
      subtype: "task_started",
      task_id: "b1",
      tool_use_id: "sh",
      description: "sleep",
      task_type: "local_bash",
      is_backgrounded: true,
      _t: 1,
    });
    expect(S2.tasks.get("sh")).toMatchObject({ type: "local_bash", background: true, status: "running" });
  });
});

describe("sub-agent frames", () => {
  const S = run(loadSession("subagents"));
  const scene = buildScene(S, Number.POSITIVE_INFINITY);

  it("lays each sub-agent's work inside its frame, nested frames included", () => {
    const outer = frameOf(scene.nodes, A);
    const nested = frameOf(scene.nodes, N);
    // a search, a source read and the nested sub-agent
    expect(outer.frame).toMatchObject({ depth: 1, collapsed: false, children: 3, status: "completed" });
    expect(inside(outer, nested)).toBe(true);
    for (const id of ["q:toolu_s1", "s:https://www.sneresearch.com/en/insight/release_view/2026"]) {
      const n = scene.byId.get(id);
      expect(n, id).toBeDefined();
      expect(inside(outer, n as SceneNode), id).toBe(true);
    }
    const open = buildScene(S, Number.POSITIVE_INFINITY, { frames: new Map([[`w:${N}`, true]]) });
    expect(inside(frameOf(open.nodes, N), open.byId.get("q:toolu_s2") as SceneNode)).toBe(true);
    expect(inside(frameOf(open.nodes, A), frameOf(open.nodes, N))).toBe(true);
    // the frame's own card sits on top; children start below it
    expect(scene.byId.get("q:toolu_s1")?.y).toBe(outer.y + FRAME.head);
    expect(scene.byId.get("q:toolu_s1")?.x).toBe(outer.x + FRAME.pad);
  });

  it("keeps sub-agent work inside its frame, which is as wide as any other action", () => {
    const outer = frameOf(scene.nodes, A);
    expect(outer.w).toBe(LANE.do);
    // nothing it read is beside the main agent's actions
    const left = scene.nodes.filter((n) => (n.type === "query" || n.type === "source") && n.x < scene.lanes.do.x);
    expect(left).toEqual([]);
  });

  it("collapses finished nested frames by default, and follows the user's choice", () => {
    // a finished depth-2 frame starts collapsed
    expect(frameOf(scene.nodes, N).frame.collapsed).toBe(true);
    // the frame stands for what is inside it
    expect(scene.byId.get("q:toolu_s2")?.id).toBe(`w:${N}`);
    const open = buildScene(S, Number.POSITIVE_INFINITY, {
      frames: new Map([
        [`w:${N}`, true],
        [`w:${A}`, true],
      ]),
    });
    expect(open.byId.get("q:toolu_s2")?.type).toBe("query");
    const shut = buildScene(S, Number.POSITIVE_INFINITY, { frames: new Map([[`w:${A}`, false]]) });
    const f = frameOf(shut.nodes, A);
    expect(f.frame.collapsed).toBe(true);
    expect(f.h).toBe(FRAME.head);
    expect(shut.byId.get("q:toolu_s1")?.id).toBe(`w:${A}`);
  });

  it("marks a background frame and keeps its later work in the band it started in", () => {
    const bg = frameOf(scene.nodes, B);
    expect(bg.frame).toMatchObject({ background: true, taskId: "task_bg" });
    expect(inside(bg, scene.byId.get("q:toolu_s3") as SceneNode)).toBe(true);
  });

  it("frames a running nested sub-agent expanded while it works", () => {
    const evs = loadSession("subagents");
    const at = evs.findIndex(
      (e) => e.type === "user" && (e as { parent_tool_use_id?: string }).parent_tool_use_id === N,
    );
    const mid = run(evs.slice(0, at + 1));
    const sc = buildScene(mid, Number.POSITIVE_INFINITY);
    expect(frameOf(sc.nodes, N).frame).toMatchObject({ collapsed: false, status: "running", depth: 2 });
  });

  it("replays through a timeline to the same frames as applying forward", () => {
    const tl = new Timeline();
    tl.load(loadSession("subagents"));
    tl.seek(tl.total);
    tl.seek(tl.total / 2);
    tl.seek(tl.total);
    const a = buildScene(tl.state as RunState, Number.POSITIVE_INFINITY);
    expect(a.nodes.map((n) => [n.id, n.x, n.y, n.w, n.h])).toEqual(scene.nodes.map((n) => [n.id, n.x, n.y, n.w, n.h]));
  });
});
