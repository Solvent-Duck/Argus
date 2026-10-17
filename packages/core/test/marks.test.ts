import { describe, expect, it } from "vitest";
import {
  chooseView,
  degradeVisual,
  type FacetVisual,
  type FunnelVisual,
  facetLayout,
  facetPath,
  funnelGeometry,
  isBridge,
  type PointVisual,
  pointGeometry,
  type TimelineVisual,
  visualRows,
  visualSize,
  type WaterfallVisual,
  waterfallGeometry,
} from "../src/index.ts";

type Field = { name: string; type: string; unit?: string; scale?: string[] };
const spec = (
  intent: string,
  fields: Field[],
  rows: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
) => ({
  id: "v",
  title: "A view",
  intent,
  fields,
  rows,
  ...extra,
});
const N = (name: string): Field => ({ name, type: "nominal" });
const Q = (name: string, unit?: string): Field => ({ name, type: "quantitative", ...(unit ? { unit } : {}) });
const T = (name: string): Field => ({ name, type: "temporal" });
const ok = (input: unknown) => {
  const r = chooseView(input);
  if (!r.ok) throw new Error(r.error);
  return r;
};

const peers = spec(
  "relationship",
  [N("company"), Q("growth", "%"), Q("margin", "%")],
  [
    ["Acme", 12, 18],
    ["Beta", 30, 6],
    ["Cora", 8, 22],
    ["Dyna", 20, 14],
    ["Eon", 15, 15],
  ].map(([company, growth, margin]) => ({ company, growth, margin })),
);
const bridge = spec(
  "flow",
  [N("step"), Q("ebitda", "$M")],
  [
    ["FY25", 100],
    ["Price", 12],
    ["Volume", -5],
    ["Mix", 3],
    ["FY26", 110],
  ].map(([step, ebitda]) => ({ step, ebitda })),
);
const pipeline = spec(
  "flow",
  [{ name: "stage", type: "ordinal", scale: ["Sourced", "Screened", "Met", "LOI"] }, Q("companies")],
  [
    ["Sourced", 140],
    ["Screened", 40],
    ["Met", 12],
    ["LOI", 3],
  ].map(([stage, companies]) => ({ stage, companies })),
);
const events = spec(
  "sequence",
  [T("date"), N("event"), N("owner")],
  [
    ["2026-09-30", "Close", "Legal"],
    ["2026-03-15", "First call", "Partner"],
    ["2026-06-01", "LOI signed", "Deal team"],
  ].map(([date, event, owner]) => ({ date, event, owner })),
);
const regions = ["NE", "SE", "MW", "SW", "W", "NW", "PL", "MA", "GL", "TX"];
const byRegion = spec(
  "trend",
  [T("year"), N("region"), Q("revenue", "$M")],
  regions.flatMap((region, k) =>
    [2021, 2022, 2023, 2024, 2025].map((year, i) => ({ year, region, revenue: 10 + k * 2 + i * (k % 3) })),
  ),
);

describe("the new marks in the gallery", () => {
  it("draws two numbers per row as points, named by the field that differs on every row", () => {
    const r = ok(peers);
    expect(r.mark).toBe("point");
    const v = r.visual as PointVisual;
    expect(v.points.map((p) => p.label)).toEqual(["Acme", "Beta", "Cora", "Dyna", "Eon"]);
    expect([v.xUnit, v.yUnit]).toEqual(["%", "%"]);
  });

  it("draws a bridge from one total to another as a waterfall, with the ends as totals", () => {
    const r = ok(bridge);
    expect(r.mark).toBe("waterfall");
    expect(r.warnings.some((w) => /flows have no mark/.test(w))).toBe(false);
    const v = r.visual as WaterfallVisual;
    expect(v.steps.map((s) => [s.label, s.total, s.start, s.end])).toEqual([
      ["FY25", true, 0, 100],
      ["Price", false, 100, 112],
      ["Volume", false, 112, 107],
      ["Mix", false, 107, 110],
      ["FY26", true, 0, 110],
    ]);
  });

  it("adds a total when the steps are contributions rather than a bridge", () => {
    expect(isBridge([5, 3, -2])).toBe(false);
    const v = ok({ ...bridge, mark: "waterfall", rows: bridge.rows.slice(1, 4) }).visual as WaterfallVisual;
    expect(v.steps.at(-1)).toMatchObject({ label: "Total", total: true, end: 10 });
  });

  it("draws stages that only narrow as a funnel, with conversion from the stage before", () => {
    const r = ok(pipeline);
    expect(r.mark).toBe("funnel");
    const v = r.visual as FunnelVisual;
    expect(v.stages.map((s) => s.conversion?.toFixed(2) ?? null)).toEqual([null, "0.29", "0.30", "0.25"]);
    expect(v.stages[3]?.share).toBeCloseTo(3 / 140);
  });

  it("puts dated events in order on a timeline, with a second line from the other category", () => {
    const r = ok(events);
    expect(r.mark).toBe("timeline");
    const v = r.visual as TimelineVisual;
    expect(v.events.map((e) => [e.label, e.detail])).toEqual([
      ["First call", "Partner"],
      ["LOI signed", "Deal team"],
      ["Close", "Legal"],
    ]);
  });

  it("splits ten series into small multiples, largest latest value first", () => {
    const r = ok(byRegion);
    expect(r.mark).toBe("facet");
    const v = r.visual as FacetVisual;
    expect(v.panels).toHaveLength(10);
    const last = v.panels.map((p) => p.values.at(-1) ?? 0);
    expect(last).toEqual([...last].sort((a, b) => b - a));
  });

  it("uses small multiples for a few series only when asked with encoding.facet", () => {
    const three = { ...byRegion, rows: byRegion.rows.filter((r) => ["NE", "SE", "MW"].includes(r.region as string)) };
    expect(ok(three).mark).toBe("line");
    expect(ok({ ...three, encoding: { facet: "region" } }).mark).toBe("facet");
  });
});

describe("hard rules for the new marks", () => {
  it("refuses a funnel that widens", () => {
    // the scale fixes the stage order, so widening means the numbers grow along it
    const values = [3, 12, 40, 140];
    const r = chooseView({
      ...pipeline,
      mark: "funnel",
      rows: pipeline.rows.map((row, i) => ({ ...row, companies: values[i] })),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/a funnel only narrows/);
  });

  it("refuses more colours than a scatter can keep apart", () => {
    const r = chooseView({
      ...peers,
      mark: "point",
      fields: [...peers.fields, N("sector")],
      rows: peers.rows.map((row, i) => ({ ...row, sector: `s${i}` })),
      encoding: { color: "sector", label: "company" },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/at most 3 colours/);
  });

  it("refuses a timeline with nothing to name the events", () => {
    const r = chooseView(spec("sequence", [T("date"), Q("n")], [{ date: "2026-01-01", n: 1 }], { mark: "timeline" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/names each event/);
  });
});

describe("geometry and tiles for the new marks", () => {
  it("keeps every point inside the plot and every waterfall link between its bars", () => {
    const p = ok(peers).visual as PointVisual;
    const { w, h } = visualSize(p);
    const g = pointGeometry(p, w, h);
    for (const pt of g.points) {
      expect(pt.cx).toBeGreaterThanOrEqual(g.plot.x);
      expect(pt.cx).toBeLessThanOrEqual(g.plot.x + g.plot.w);
      expect(pt.cy).toBeGreaterThanOrEqual(g.plot.y);
      expect(pt.cy).toBeLessThanOrEqual(g.plot.y + g.plot.h);
    }
    const wf = ok(bridge).visual as WaterfallVisual;
    const wg = waterfallGeometry(wf, visualSize(wf).w, visualSize(wf).h);
    expect(wg.bars.map((b) => b.tone)).toEqual(["total", "up", "down", "up", "total"]);
    expect(wg.links).toHaveLength(4);
    for (const l of wg.links) expect(l.x2).toBeGreaterThan(l.x1);
  });

  it("centres funnel bars and sizes them by share", () => {
    const f = ok(pipeline).visual as FunnelVisual;
    const g = funnelGeometry(f, visualSize(f).w, visualRows(f).body.y);
    expect(g.rows[0]?.bar.w).toBeCloseTo(g.area.w);
    const last = g.rows[3]?.bar;
    expect((last?.x ?? 0) + (last?.w ?? 0) / 2).toBeCloseTo(g.area.x + g.area.w / 2, 0);
  });

  it("draws small multiples on one shared scale", () => {
    const f = ok(byRegion).visual as FacetVisual;
    const L = facetLayout(f, visualSize(f).w);
    expect(L.cols).toBe(3);
    const top = facetPath(f.panels[0]?.values ?? [], L).last;
    const bottom = facetPath(f.panels.at(-1)?.values ?? [], L).last;
    expect(top?.y).toBeLessThan(bottom?.y ?? 0); // the largest panel ends higher on the shared scale
  });

  it("keeps the emphasised and latest events, and the first six panels, on a tile", () => {
    const many = spec(
      "sequence",
      [T("date"), N("event")],
      Array.from({ length: 10 }, (_, i) => ({ date: `2026-0${(i % 9) + 1}-1${i % 9}`, event: `e${i}` })),
      { emphasis: [{ where: { event: "e0" } }] },
    );
    const tl = ok(many).visual as TimelineVisual;
    const tile = degradeVisual(tl, "tile") as TimelineVisual;
    expect(tile.events).toHaveLength(6);
    expect(tile.events.some((e) => e.label === "e0")).toBe(true);
    expect(tile.total).toBe(10);
    const facet = degradeVisual(ok(byRegion).visual, "tile") as FacetVisual;
    expect(facet.panels).toHaveLength(6);
    expect(facet.total).toBe(10);
  });
});
