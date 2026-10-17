import { describe, expect, it } from "vitest";
import {
  type BarVisual,
  barGeometry,
  type CalloutVisual,
  calloutLines,
  type DonutVisual,
  deltaText,
  deltaTone,
  donutGeometry,
  formatPct,
  formatValue,
  type MetricVisual,
  metricText,
  niceDomain,
  parseVisual,
  refsOf,
  roundedBarPath,
  sparkPath,
  titleHeight,
  VISUAL_INSTRUCTIONS,
  VISUAL_KINDS,
  visualInputShapes,
  visualKindOfTool,
  visualRows,
  visualSize,
  visualToolName,
} from "../src/index.ts";

const URL_A = "https://www.eia.gov/outlooks/steo/";

const metric: MetricVisual = {
  kind: "metric",
  id: "m1",
  title: "US crude output",
  value: 13.2,
  unit: "mb/d",
  delta: { value: 0.4, good: "up", label: "vs 2024" },
  spark: [12.1, 12.4, 12.9, 13.2],
  ref: URL_A,
};
const bar: BarVisual = {
  kind: "bar",
  id: "b1",
  title: "Capex by company",
  categories: ["Exxon", "Chevron", "Shell"],
  series: [
    { name: "2024", values: [28, 17, 22], ref: URL_A },
    { name: "2025", values: [30, 19, 20] },
  ],
  stacked: false,
  orientation: "horizontal",
  unit: "$B",
};
const donut: DonutVisual = {
  kind: "donut",
  id: "d1",
  title: "Share of output",
  slices: [
    { label: "Permian", value: 6.4 },
    { label: "Bakken", value: 1.2 },
    { label: "Other", value: 5.6, ref: "tool:toolu_01" },
  ],
};
const callout: CalloutVisual = {
  kind: "callout",
  id: "c1",
  title: "Output is flat",
  tone: "finding",
  body: "Output grew less than one percent year on year even as rig counts rose, which points to efficiency gains rather than new capacity.",
};

describe("parseVisual", () => {
  it("accepts each kind and fills defaults", () => {
    for (const v of [metric, bar, donut, callout]) expect(parseVisual(v).ok).toBe(true);
    const r = parseVisual({ ...bar, stacked: undefined, orientation: undefined });
    expect(r.ok && r.visual.kind === "bar" && [r.visual.stacked, r.visual.orientation]).toEqual([false, "horizontal"]);
  });

  it("covers every kind in the sample set", () => {
    expect(VISUAL_KINDS.sort()).toEqual(["bar", "callout", "donut", "metric"]);
  });

  it("trims strings", () => {
    const r = parseVisual({ ...callout, title: "  Output is flat  " });
    expect(r.ok && r.visual.title).toBe("Output is flat");
  });

  it("names the allowed kinds when kind is wrong or missing", () => {
    for (const bad of [{ ...bar, kind: "radar" }, { id: "x" }, null, "bar"]) {
      const r = parseVisual(bad);
      expect(r.ok || r.error).toMatch(/kind: must be one of bar, callout, donut, metric|kind: must be one of/);
    }
  });

  it("reports a series whose length does not match the categories", () => {
    const r = parseVisual({ ...bar, series: [{ name: "2024", values: [1, 2] }] });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toBe("series.0.values: has 2 values but there are 3 categories");
  });

  it("rejects negative stacked values but allows them in grouped bars", () => {
    const neg = { ...bar, series: [{ name: "a", values: [-1, 2, 3] }] };
    expect(parseVisual(neg).ok).toBe(true);
    expect(parseVisual({ ...neg, stacked: true }).ok).toBe(false);
  });

  it("rejects bad refs, bad ids, unknown fields and degenerate donuts", () => {
    expect(parseVisual({ ...metric, ref: "eia.gov" }).ok).toBe(false);
    expect(parseVisual({ ...metric, id: "has space" }).ok).toBe(false);
    expect(parseVisual({ ...metric, color: "red" }).ok).toBe(false);
    expect(parseVisual({ ...metric, value: Number.NaN }).ok).toBe(false);
    expect(
      parseVisual({
        ...donut,
        slices: [
          { label: "a", value: 0 },
          { label: "b", value: 0 },
        ],
      }).ok,
    ).toBe(false);
  });

  it("steers the agent away from one-bar charts and thin or crowded donuts", () => {
    const one = parseVisual({ ...bar, categories: ["Exxon"], series: [{ name: "2025", values: [30] }] });
    expect(!one.ok && one.error).toMatch(/at least two bars; for one number use present_metric/);
    const two = parseVisual({ ...donut, slices: donut.slices.slice(0, 2) });
    expect(!two.ok && two.error).toMatch(/at least 3 slices/);
    const many = parseVisual({ ...donut, slices: Array.from({ length: 7 }, (_, i) => ({ label: `s${i}`, value: 1 })) });
    expect(!many.ok && many.error).toMatch(/at most 6 slices/);
    // one category with two series is still a comparison
    expect(
      parseVisual({
        ...bar,
        categories: ["Exxon"],
        series: [
          { name: "a", values: [1] },
          { name: "b", values: [2] },
        ],
      }).ok,
    ).toBe(true);
  });

  it("caps the number of problems it reports", () => {
    const r = parseVisual({ kind: "bar", id: "!", title: "", categories: [], series: [] });
    expect(!r.ok && r.error.split("\n").length).toBeLessThanOrEqual(7);
  });
});

describe("tool plumbing", () => {
  it("offers each kind's fields without the kind tag", () => {
    expect(Object.keys(visualInputShapes).sort()).toEqual(["bar", "callout", "donut", "metric"]);
    for (const k of VISUAL_KINDS) {
      expect(visualInputShapes[k]).not.toHaveProperty("kind");
      expect(visualInputShapes[k]).toHaveProperty("id");
    }
  });

  it("maps tool names to kinds and back", () => {
    for (const k of VISUAL_KINDS) expect(visualKindOfTool(visualToolName(k))).toBe(k);
    expect(visualKindOfTool("mcp__argus__present_radar")).toBeNull();
    expect(visualKindOfTool("mcp__other__present_bar")).toBeNull();
    expect(visualKindOfTool("WebSearch")).toBeNull();
  });
});

describe("VISUAL_INSTRUCTIONS", () => {
  it("names the offered tools, asks for refs, and stays short", () => {
    for (const t of ["present_view", "present_callout"]) expect(VISUAL_INSTRUCTIONS).toContain(t);
    expect(VISUAL_INSTRUCTIONS).toMatch(/ref/);
    expect(VISUAL_INSTRUCTIONS.length).toBeLessThan(1100);
  });
});

describe("refsOf", () => {
  it("collects series, slice and top-level refs without duplicates", () => {
    expect(refsOf(metric)).toEqual([URL_A]);
    expect(refsOf(bar)).toEqual([URL_A]);
    expect(refsOf(donut)).toEqual(["tool:toolu_01"]);
    expect(refsOf(callout)).toEqual([]);
  });
});

describe("numbers", () => {
  it("builds round domains that include zero", () => {
    expect(niceDomain(0, 30)).toEqual({ min: 0, max: 30, step: 10 });
    expect(niceDomain(3, 87)).toMatchObject({ min: 0, max: 100, step: 50 });
    expect(niceDomain(-5, 12)).toMatchObject({ min: -5, max: 15, step: 5 });
    expect(niceDomain(0, 0).max).toBeGreaterThan(0);
  });

  it("formats values compactly with units", () => {
    expect(formatValue(1250)).toBe("1250");
    expect(formatValue(12500)).toBe("12.5k");
    expect(formatValue(3_400_000)).toBe("3.4M");
    expect(formatValue(0.5, "%")).toBe("0.5%");
    expect(formatValue(28, "$B")).toBe("28 $B");
    expect(formatValue(28, "$")).toBe("$28");
    expect(formatValue(-28, "$")).toBe("-$28");
  });
});

describe("metric", () => {
  it("reads good and bad from the direction that counts as improvement", () => {
    expect(deltaTone({ value: 1, good: "up" })).toBe("good");
    expect(deltaTone({ value: -1, good: "up" })).toBe("bad");
    expect(deltaTone({ value: -1, good: "down" })).toBe("good");
    expect(deltaTone({ value: 0, good: "down" })).toBe("neutral");
    expect(deltaTone({ value: 5, good: "neutral" })).toBe("neutral");
  });

  it("writes the delta and the headline value", () => {
    expect(deltaText({ value: 0.4, good: "up", label: "vs 2024" })).toBe("+0.4 vs 2024");
    expect(deltaText({ value: -3, unit: "pp", good: "up" })).toBe("−3 pp");
    expect(metricText(metric)).toBe("13.2 mb/d");
    expect(metricText({ ...metric, value: "n/a", unit: undefined })).toBe("n/a");
  });

  it("scales a sparkline into its box", () => {
    const { d, last } = sparkPath([1, 3, 2], 60, 20);
    expect(d).toBe("M0.0,20.0 L30.0,0.0 L60.0,10.0");
    expect(last).toEqual({ x: 60, y: 10 });
    expect(sparkPath([5, 5], 10, 10).d).toBe("M0.0,10.0 L10.0,10.0");
  });
});

describe("barGeometry", () => {
  const size = visualSize(bar);
  const g = barGeometry(bar, size.w, size.h);

  it("keeps every bar inside the plot, proportional to its value", () => {
    for (const grp of g.groups)
      for (const b of grp.bars) {
        expect(b.rect.x).toBeGreaterThanOrEqual(g.plot.x - 0.01);
        expect(b.rect.x + b.rect.w).toBeLessThanOrEqual(g.plot.x + g.plot.w + 0.01);
        expect(b.rect.y).toBeGreaterThanOrEqual(g.plot.y - 0.01);
        expect(b.rect.y + b.rect.h).toBeLessThanOrEqual(g.plot.y + g.plot.h + 0.01);
      }
    const [exxon] = g.groups;
    const [a, b] = exxon?.bars ?? [];
    expect((a?.rect.w ?? 0) / (b?.rect.w ?? 1)).toBeCloseTo(28 / 30, 1);
    expect(g.ticks[0]?.pos).toBeCloseTo(g.zero, 5);
  });

  it("puts grouped bars side by side and stacked bars end to end", () => {
    const [first] = g.groups;
    expect(first?.bars[0]?.rect.y).toBeLessThan(first?.bars[1]?.rect.y ?? 0);
    const stacked = { ...bar, stacked: true };
    const s = barGeometry(stacked, size.w, visualSize(stacked).h);
    const [x0] = s.groups;
    const [p, q] = x0?.bars ?? [];
    expect(p?.rect.y).toBe(q?.rect.y);
    expect((p?.rect.x ?? 0) + (p?.rect.w ?? 0)).toBeCloseTo(q?.rect.x ?? 0, 1);
  });

  it("grows bars up when vertical and draws negatives below the zero line", () => {
    const v: BarVisual = {
      ...bar,
      orientation: "vertical",
      series: [{ name: "Δ", values: [5, -3, 0] }],
    };
    const vg = barGeometry(v, VISUAL_SIZE_W(v), visualSize(v).h);
    const [up, down, none] = vg.groups.map((x) => x.bars[0]?.rect);
    expect((up?.y ?? 0) + (up?.h ?? 0)).toBeCloseTo(vg.zero, 1);
    expect(down?.y).toBeCloseTo(vg.zero, 1);
    expect(none?.h).toBe(0);
  });

  it("makes taller nodes for more categories", () => {
    const more = {
      ...bar,
      categories: [...bar.categories, "BP"],
      series: bar.series.map((s) => ({ ...s, values: [...s.values, 1] })),
    };
    expect(visualSize(more).h).toBeGreaterThan(size.h);
  });
});

const VISUAL_SIZE_W = (v: BarVisual) => visualSize(v).w;

describe("roundedBarPath", () => {
  const r = { x: 10, y: 20, w: 50, h: 12 };
  it("rounds only the data end", () => {
    expect(roundedBarPath(r, "right")).toBe("M10,20 H56 A4,4 0 0 1 60,24 V28 A4,4 0 0 1 56,32 H10 Z");
    expect(roundedBarPath(r, "left")).toBe("M60,20 H14 A4,4 0 0 0 10,24 V28 A4,4 0 0 0 14,32 H60 Z");
    expect(roundedBarPath({ x: 0, y: 0, w: 12, h: 40 }, "top")).toBe(
      "M0,40 V4 A4,4 0 0 1 4,0 H8 A4,4 0 0 1 12,4 V40 Z",
    );
    expect(roundedBarPath({ x: 0, y: 0, w: 12, h: 40 }, "bottom")).toBe(
      "M0,0 H12 V36 A4,4 0 0 1 8,40 H4 A4,4 0 0 1 0,36 Z",
    );
    expect(roundedBarPath(r, "none")).toBe("M10,20 H60 V32 H10 Z");
  });

  it("shrinks the radius for thin bars and survives zero size", () => {
    expect(roundedBarPath({ x: 0, y: 0, w: 2, h: 10 }, "right")).toContain("A1,1");
    for (const end of ["right", "left", "top", "bottom", "none"] as const)
      expect(roundedBarPath({ x: 5, y: 5, w: 0, h: 0 }, end)).not.toContain("NaN");
  });
});

describe("formatPct", () => {
  it("keeps small shares honest", () => {
    expect([0, 0.2, 4.25, 4, 38.4, 100].map(formatPct)).toEqual(["0%", "<1%", "4.3%", "4%", "38%", "100%"]);
  });
});

describe("donutGeometry", () => {
  it("sweeps the full circle from 12 o'clock with shares that sum to 100", () => {
    const g = donutGeometry(donut, 100, 100, 60);
    expect(g.arcs[0]?.start).toBeCloseTo(-Math.PI / 2);
    expect(g.arcs.at(-1)?.end).toBeCloseTo(-Math.PI / 2 + Math.PI * 2);
    expect(g.arcs.reduce((s, a) => s + a.pct, 0)).toBeCloseTo(100);
    expect(g.total).toBeCloseTo(13.2);
    expect(g.totalLabel).toBe("13.2");
    expect(donutGeometry({ ...donut, center: "mb/d" }, 0, 0, 10).totalLabel).toBe("mb/d");
  });

  it("leaves a gap between slices without moving their true angles", () => {
    const flush = donutGeometry(donut, 100, 100, 60);
    const gapped = donutGeometry(donut, 100, 100, 60, undefined, 2);
    expect(gapped.arcs.map((a) => [a.start, a.end])).toEqual(flush.arcs.map((a) => [a.start, a.end]));
    expect(gapped.arcs[0]?.d).not.toBe(flush.arcs[0]?.d);
    for (const a of gapped.arcs) expect(a.d).not.toContain("NaN");
  });

  it("draws closed paths, including a full ring and an empty slice", () => {
    const g = donutGeometry(donut, 100, 100, 60);
    for (const a of g.arcs) expect(a.d).toMatch(/^M.*Z$/);
    const full = donutGeometry(
      {
        ...donut,
        slices: [
          { label: "a", value: 1 },
          { label: "b", value: 0 },
        ],
      },
      100,
      100,
      60,
    );
    expect(full.arcs[0]?.d).toMatch(/Z$/);
    expect(full.arcs[0]?.d).not.toContain("NaN");
    expect(full.arcs[1]?.d).toBe("");
  });
});

describe("callout", () => {
  it("wraps without losing words and sizes the node to fit", () => {
    const lines = calloutLines(callout);
    expect(lines.join(" ")).toBe(callout.body);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(44);
    const short = { ...callout, body: "Flat." };
    expect(visualSize(callout).h).toBeGreaterThan(visualSize(short).h);
  });
});

describe("titleHeight", () => {
  it("grows with the headline, up to three lines, and leaves room for a callout's tag", () => {
    const short = titleHeight(metric);
    const long = titleHeight({
      ...metric,
      title: "Cash cushion through the trough: cash and short-term investments, Aug 29, 2026",
    });
    const huge = titleHeight({ ...metric, title: "x ".repeat(50).trim() });
    expect(long).toBeGreaterThan(short);
    expect(huge).toBe(titleHeight({ ...metric, title: "y ".repeat(48).trim() }));
    expect(huge).toBeLessThanOrEqual(9 + 3 * 15 + 8);
    const body = "ok";
    const plain = { ...callout, title: "A finding of about this length ok", body };
    expect(titleHeight({ ...plain, title: "A finding of about this length ok x" })).toBeGreaterThanOrEqual(
      titleHeight(plain),
    );
  });
});

describe("visualRows", () => {
  it("splits every kind into bands that add up to the node height", () => {
    const noted = { ...bar, note: "Source: filings" };
    for (const v of [
      metric,
      bar,
      noted,
      { ...bar, series: [bar.series[0] as BarVisual["series"][number]] },
      donut,
      callout,
    ]) {
      const r = visualRows(v);
      const sum = r.title.h + (r.legend?.h ?? 0) + r.body.h + (r.note?.h ?? 0) + r.footer.h;
      expect(sum).toBe(visualSize(v).h);
      expect(r.body.h).toBeGreaterThan(0);
    }
    expect(visualRows(bar).legend).not.toBeNull();
    expect(visualRows(metric).legend).toBeNull();
  });
});

describe("determinism", () => {
  it("returns identical output for identical input", () => {
    const run = () => JSON.stringify([visualSize(bar), barGeometry(bar, 360, 200), donutGeometry(donut, 0, 0, 50)]);
    expect(run()).toBe(run());
  });
});
