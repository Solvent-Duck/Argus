import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  type BarVisual,
  buildBoard,
  buildScene,
  cursorVerb,
  DEFAULT_PROFILE,
  degradeVisual,
  freshState,
  type HeatmapVisual,
  heatmapLayout,
  type RunState,
  type TableVisual,
  Timeline,
  tableLayout,
  visualRows,
  visualSize,
} from "../src/index.ts";

const call = (id: string, name: string, input: Record<string, unknown>, t: number): AgentEvent => ({
  type: "assistant",
  _t: t,
  message: { content: [{ type: "tool_use", id, name: `mcp__argus__${name}`, input }] },
});
const result = (id: string, t: number, isError = false): AgentEvent => ({
  type: "user",
  _t: t,
  message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok", is_error: isError }] },
});
const turn = (t: number): AgentEvent =>
  ({ type: "argus", subtype: "turn", _t: t, turn: 1, text: "Diligence on Acme" }) as AgentEvent;
const run = (events: AgentEvent[]): RunState => {
  const S = freshState();
  for (const ev of events) apply(S, ev);
  return S;
};

const matrix = {
  id: "dd-matrix",
  deliverable: "dd",
  title: "Commercial is the open risk",
  intent: "status",
  fields: [
    { name: "workstream", type: "nominal" },
    { name: "dimension", type: "nominal" },
    { name: "rating", type: "ordinal", scale: ["red", "amber", "green"] },
  ],
  rows: [
    { workstream: "Commercial", dimension: "Payer mix", rating: "red", ref: "https://acme.example/dataroom" },
    { workstream: "Commercial", dimension: "Churn", rating: "amber", ref: "https://acme.example/dataroom" },
    { workstream: "Legal", dimension: "Payer mix", rating: "green", ref: "https://acme.example/dataroom" },
    { workstream: "Legal", dimension: "Churn", rating: "green", ref: "https://acme.example/dataroom" },
  ],
};

const events: AgentEvent[] = [
  turn(0),
  call(
    "b1",
    "begin_task",
    { id: "dd", title: "Acme diligence", goal: "Go / no-go", outline: ["Financial", "Commercial", "Legal"] },
    100,
  ),
  result("b1", 110),
  call("u1", "update_task", { id: "dd", steps: { Financial: "done", Commercial: "doing" } }, 200),
  result("u1", 210),
  call("v1", "present_view", matrix, 300),
  result("v1", 310),
  call(
    "u2",
    "update_task",
    { id: "dd", bottom_line: { line: "Hold: payer mix is shifting to Medicaid", verdict: "hold" }, lead: "dd-matrix" },
    400,
  ),
  result("u2", 410),
];

describe("deliverables in RunState", () => {
  it("opens a deliverable with its outline as steps, then fills in steps, the bottom line and views", () => {
    const S = run(events);
    expect(S.deliverables).toHaveLength(1);
    const d = S.deliverables[0];
    expect(d?.id).toBe("d:dd");
    expect(d?.steps.map((s) => [s.label, s.status])).toEqual([
      ["Financial", "done"],
      ["Commercial", "doing"],
      ["Legal", "todo"],
    ]);
    expect(d?.bottom).toMatchObject({ line: "Hold: payer mix is shifting to Medicaid", verdict: "hold", t: 410 });
    expect(d?.panels).toEqual(["v:dd-matrix"]);
    expect(d?.lead).toBe("v:dd-matrix");
    expect(S.visuals[0]?.visual.kind).toBe("heatmap");
    expect(S.pendingTasks.size).toBe(0);
    expect(S.work).toHaveLength(0); // task calls draw no call card
  });

  it("ignores failed calls and updates to a task that was never begun", () => {
    const S = run([
      call("b1", "begin_task", { id: "dd", title: "Acme", outline: ["A"] }, 0),
      result("b1", 1, true),
      call("u1", "update_task", { id: "dd", steps: { A: "done" } }, 2),
      result("u1", 3),
    ]);
    expect(S.deliverables).toHaveLength(0);
  });

  it("adds steps an update names, and revises a deliverable begun again with the same id", () => {
    const S = run([
      ...events.slice(0, 3),
      call(
        "u3",
        "update_task",
        { id: "dd", steps: { "Data-room requests": { status: "blocked", note: "No cap table" } } },
        500,
      ),
      result("u3", 510),
      call("b2", "begin_task", { id: "dd", title: "Acme diligence (v2)", outline: ["Legal", "Tech"] }, 600),
      result("b2", 610),
    ]);
    const d = S.deliverables[0];
    expect(d?.title).toBe("Acme diligence (v2)");
    expect(d?.steps.map((s) => s.label)).toEqual(["Financial", "Commercial", "Legal", "Data-room requests", "Tech"]);
    expect(d?.steps[3]).toMatchObject({ status: "blocked", note: "No cap table" });
  });

  it("puts a visual with no deliverable named into the latest deliverable of its turn", () => {
    const S = run([
      ...events.slice(0, 3),
      call("c1", "present_callout", { id: "c", title: "Flat", tone: "finding", body: "Output was flat." }, 300),
      result("c1", 310),
    ]);
    expect(S.deliverables[0]?.panels).toEqual(["v:c"]);
  });

  it("draws a deliverable node in the results lane and names it in the cursor verb", () => {
    const S = run(events.slice(0, 5));
    const scene = buildScene(S, Number.POSITIVE_INFINITY);
    const node = scene.nodes.find((n) => n.id === "d:dd");
    expect(node?.type).toBe("deliverable");
    if (node?.type === "deliverable") expect(node.progress).toEqual({ done: 1, doing: 1, blocked: 0, total: 3 });
    expect(cursorVerb(S)).toBe("Updating Acme diligence");
  });

  it("replays to the same state when seeking back and forth", () => {
    const tl = new Timeline();
    tl.load(events);
    tl.seek(250);
    expect(tl.state.deliverables[0]?.steps[0]?.status).toBe("done");
    expect(tl.state.deliverables[0]?.bottom).toBeNull();
    tl.seek(1000);
    tl.seek(250);
    expect(tl.state.deliverables[0]?.bottom).toBeNull();
    expect(tl.state.deliverables[0]?.panels).toEqual([]);
  });
});

describe("deliverables on the Board", () => {
  const profile = { ...DEFAULT_PROFILE, id: "a", name: "Analyst" };

  it("shows the bottom line, progress and lead view, sized for a tile", () => {
    const [w] = buildBoard([{ profile, state: run(events) }], 1000, {});
    expect(w?.deliverable?.title).toBe("Acme diligence");
    expect(w?.deliverable?.bottom?.line).toBe("Hold: payer mix is shifting to Medicaid");
    expect(w?.deliverable?.progress).toEqual({ done: 1, doing: 1, blocked: 0, total: 3 });
    expect(w?.visual?.id).toBe("v:dd-matrix");
    expect(w?.delta).toBeNull(); // never looked: everything is new, so nothing is singled out
  });

  it("says what changed since you last looked, and marks it", () => {
    const [w] = buildBoard([{ profile, state: run(events) }], 1000, { a: 250 });
    expect(w?.delta).toEqual({ count: 2, text: "new bottom line · 1 view" });
    expect(w?.deliverable?.bottom?.fresh).toBe(true);
    expect(w?.deliverable?.steps.some((s) => s.fresh)).toBe(false);
    const [early] = buildBoard([{ profile, state: run(events) }], 1000, { a: 150 });
    expect(early?.delta?.text).toBe("+1 done · 1 step moved · new bottom line · 1 view");
    expect(early?.deliverable?.steps.filter((s) => s.fresh).map((s) => s.label)).toEqual(["Financial", "Commercial"]);
  });

  it("counts new views for an agent with no deliverable", () => {
    const S = run([
      call("c1", "present_callout", { id: "c", title: "Flat", tone: "finding", body: "Output was flat." }, 300),
      result("c1", 310),
    ]);
    const [w] = buildBoard([{ profile, state: S }], 1000, { a: 0 });
    expect(w?.deliverable).toBeNull();
    expect(w?.delta).toEqual({ count: 1, text: "1 new view" });
  });
});

describe("degradation and layout", () => {
  const bar: BarVisual = {
    kind: "bar",
    id: "b",
    title: "Many",
    categories: Array.from({ length: 12 }, (_, i) => `c${i}`),
    series: [{ name: "s", values: Array.from({ length: 12 }, (_, i) => 12 - i) }],
    stacked: false,
    orientation: "horizontal",
  };

  it("keeps the top bars on a tile and says how many it left out", () => {
    const t = degradeVisual(bar, "tile") as BarVisual;
    expect(t.categories).toEqual(["c0", "c1", "c2", "c3", "c4"]);
    expect(t.note).toBe("Top 5 of 12");
    expect(degradeVisual(bar, "card")).toBe(bar);
  });

  it("keeps a heatmap's worst rows on a tile", () => {
    const rows = Array.from({ length: 12 }, (_, i) => `r${i}`);
    const h: HeatmapVisual = {
      kind: "heatmap",
      id: "h",
      title: "Status",
      xLabel: "x",
      yLabel: "y",
      columns: ["a"],
      rows,
      cells: rows.map((_, i) => [{ label: "", value: null, tone: i === 11 ? "critical" : "good", level: 1 }]),
      scale: "status",
      legend: [],
      view: { intent: "status", emphasis: [], warnings: [], refs: [] },
    };
    const t = degradeVisual(h, "tile") as HeatmapVisual;
    expect(t.rows).toHaveLength(8);
    expect(t.rows).toContain("r11");
    expect(t.note).toBe("8 of 12 rows, worst first");
  });

  it("puts emphasised table rows first on a tile and counts the rest", () => {
    const tv: TableVisual = {
      kind: "table",
      id: "t",
      title: "T",
      columns: [{ name: "n", type: "nominal" }],
      rows: Array.from({ length: 9 }, (_, i) => ({ cells: [`r${i}`], tones: [null], emphasis: i === 7 })),
      bars: null,
      total: 9,
      view: { intent: "compare", emphasis: [], warnings: [], refs: [] },
    };
    const t = degradeVisual(tv, "tile") as TableVisual;
    expect(t.rows.map((r) => r.cells[0])).toEqual(["r7", "r0", "r1", "r2", "r3"]);
    expect(tableLayout(t).more).toBe(4);
  });

  it("sizes grammar-only kinds so their rows add up", () => {
    const S = run(events);
    const v = S.visuals[0]?.visual;
    if (!v) throw new Error("no visual");
    const { h } = visualSize(v);
    const r = visualRows(v);
    expect(r.legend).not.toBeNull();
    expect(r.footer.y + r.footer.h).toBe(h);
    expect(r.body.h).toBeGreaterThan(40);
    expect(heatmapLayout({ columns: ["Revenue quality", "Margin"], rows: ["a"] }).angled).toBe(true);
    expect(heatmapLayout({ columns: ["Q1", "Q2"], rows: ["a"] }).angled).toBe(false);
  });
});
