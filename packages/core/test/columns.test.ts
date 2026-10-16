import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  balanceColumns,
  buildScene,
  COLUMN_TARGET,
  freshState,
  LANE,
  type SceneNode,
  syntheticSession,
} from "../src/index.ts";
import { sampleRun } from "./fixture.ts";

const run = (events: AgentEvent[]) => {
  const S = freshState();
  for (const ev of events) apply(S, ev);
  return buildScene(S, Number.POSITIVE_INFINITY);
};
/** Heights of each column a lane's cards occupy in one band, keyed by x. */
const columns = (nodes: SceneNode[]) => {
  const byX = new Map<number, { top: number; bottom: number }>();
  for (const n of nodes) {
    const c = byX.get(n.x) ?? { top: Number.POSITIVE_INFINITY, bottom: Number.NEGATIVE_INFINITY };
    byX.set(n.x, { top: Math.min(c.top, n.y), bottom: Math.max(c.bottom, n.y + n.h) });
  }
  return [...byX.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c.bottom - c.top);
};

describe("balanceColumns", () => {
  it("splits into contiguous columns minimising the tallest", () => {
    expect(balanceColumns([10, 10, 10, 10, 10, 10], 3)).toEqual([0, 2, 4]);
    expect(balanceColumns([50, 10, 10, 10, 10, 10], 2)).toEqual([0, 1]);
    expect(balanceColumns([5, 5], 3)).toEqual([0, 1]);
    expect(balanceColumns([7], 3)).toEqual([0]);
  });

  it("keeps hundreds of items within three even columns", () => {
    const hs = Array.from({ length: 300 }, (_, i) => 50 + (i % 7) * 10);
    const starts = balanceColumns(hs, 3);
    expect(starts).toHaveLength(3);
    const sums = starts.map((s, i) => hs.slice(s, starts[i + 1] ?? hs.length).reduce((a, b) => a + b, 0));
    expect(Math.max(...sums) - Math.min(...sums)).toBeLessThanOrEqual(Math.max(...hs));
  });
});

describe("lane columns", () => {
  it("wraps a long lane into up to three even columns, in reading order", () => {
    const scene = run(syntheticSession({ turns: 1, callsPerTurn: 200, seed: 3 }));
    const calls = scene.nodes.filter((n) => n.type === "call");
    const heights = columns(calls);
    expect(heights).toHaveLength(LANE.act.maxCols);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(250);
    // reading order: down each column, then across
    const xs = calls.map((n) => n.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
  });

  it("keeps short lanes in one column", () => {
    const scene = run(syntheticSession({ turns: 1, callsPerTurn: 4, seed: 1 }));
    expect(scene.lanes.act.cols).toBe(1);
  });

  it("keeps results linear", () => {
    const events: AgentEvent[] = [{ type: "argus", subtype: "turn", turn: 1, text: "q" }];
    const text = Array.from({ length: 30 }, (_, i) => `[[fig: F${i} | ${i} | https://x.com/${i}]]`).join("\n");
    events.push({ type: "assistant", message: { content: [{ type: "text", text }] } });
    const scene = run(events);
    expect(scene.lanes.results.cols).toBe(1);
    expect(new Set(scene.nodes.filter((n) => n.type === "figure").map((n) => n.x)).size).toBe(1);
  });

  it("makes the sample run shorter by spreading its sources", () => {
    const scene = run(sampleRun());
    expect(scene.lanes.read.cols).toBeGreaterThan(1);
    const sources = scene.nodes.filter((n) => n.type === "source");
    const tallest = Math.max(...columns(sources));
    expect(tallest).toBeLessThanOrEqual(COLUMN_TARGET + 104);
  });

  it("lines lanes up across bands and never overlaps lanes", () => {
    const scene = run(syntheticSession({ turns: 4, callsPerTurn: 60 }));
    const order = ["search", "read", "weigh", "act", "results"] as const;
    for (let i = 1; i < order.length; i++) {
      const a = scene.lanes[order[i - 1] as (typeof order)[number]];
      const b = scene.lanes[order[i] as (typeof order)[number]];
      if (a.cols && b.cols) expect(b.x).toBeGreaterThan(a.x);
    }
    const lefts = new Set(scene.nodes.filter((n) => n.type === "call").map((n) => n.x));
    expect([...lefts].every((x) => x >= scene.lanes.act.x)).toBe(true);
  });
});

describe("inputs lane", () => {
  it("shows attachments at the start of their band and links them to where they were read", () => {
    const events: AgentEvent[] = [
      {
        type: "argus",
        subtype: "turn",
        turn: 1,
        text: "Summarize",
        attachments: [
          {
            id: "aaaaaaaaaaaa",
            name: "data.csv",
            mime: "text/plain",
            bytes: 10,
            kind: "text",
            path: "attachments/data.csv",
          },
          {
            id: "bbbbbbbbbbbb",
            name: "chart.png",
            mime: "image/png",
            bytes: 99,
            kind: "image",
            path: "attachments/chart.png",
          },
        ],
      },
      {
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "r1", name: "Read", input: { file_path: "/work/s1/attachments/data.csv" } },
          ],
        },
      },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "r1", content: "a,b" }] } },
    ];
    const scene = run(events);
    expect(scene.lanes.inputs).toMatchObject({ x: 0, cols: 1 });
    const att = scene.nodes.filter((n) => n.type === "attachment");
    expect(att.map((n) => n.type === "attachment" && [n.name, n.h])).toEqual([
      ["data.csv", 46],
      ["chart.png", 118],
    ]);
    expect(scene.lanes.read.x).toBeGreaterThan(LANE.inputs.width);
    expect(scene.edges.map((e) => e.id)).toContain("e:att:aaaaaaaaaaaa:s:file:/work/s1/attachments/data.csv");
  });
});
