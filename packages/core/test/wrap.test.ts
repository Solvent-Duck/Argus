// Long text in views and deliverables wraps to measured heights instead of being cut off. The inputs are from a
// real research run (company, tech-stack and people briefs) where prose cells, event labels and step names clipped.

import { describe, expect, it } from "vitest";
import {
  type BarVisual,
  chooseView,
  deliverableLayout,
  type EntityVisual,
  entityLayout,
  type FacetVisual,
  facetLayout,
  facetPath,
  parseObject,
  type TableVisual,
  type TimelineVisual,
  tableLayout,
  timelineLayout,
  visualRows,
  visualSize,
} from "../src/index.ts";

const ok = (input: unknown) => {
  const r = chooseView(input);
  if (!r.ok) throw new Error(r.error);
  return r.visual;
};

const competitors = {
  id: "competitors",
  title: "Flex targets owner-operators that Ramp, Brex and Mercury don't center",
  intent: "compare",
  mark: "table",
  fields: [
    { name: "company", type: "nominal" },
    { name: "focus", type: "nominal" },
    { name: "how_flex_differs", type: "nominal" },
  ],
  rows: [
    { company: "Flex", focus: "Owner-operated businesses, $3M-$200M revenue", how_flex_differs: "-" },
    {
      company: "Ramp",
      focus: "Spend management for startups and mid-market finance teams",
      how_flex_differs: "Flex sells to the owner, not the finance team, and funds a 60-day float",
    },
    { company: "Rho", focus: "Banking + cards", how_flex_differs: "Short" },
  ],
};

describe("tables wrap long cells", () => {
  it("makes a row as tall as its longest cell and adds the rows up", () => {
    const t = ok(competitors) as TableVisual;
    const L = tableLayout(t);
    const [flex, ramp, rho] = L.rows;
    expect(ramp?.h).toBeGreaterThan(flex?.h ?? 0);
    expect(rho?.h).toBe(L.rowH);
    // every word of the long cell is drawn, none clipped
    const drawn = ramp?.lines[2]?.join(" ") ?? "";
    expect(drawn).toBe("Flex sells to the owner, not the finance team, and funds a 60-day float");
    const end = (L.rows.at(-1)?.y ?? 0) + (L.rows.at(-1)?.h ?? 0);
    expect(L.bodyH).toBe(end + 6);
    expect(visualSize(t).h).toBe(visualRows(t).footer.y + visualRows(t).footer.h);
  });

  it("keeps numbers on one line", () => {
    const t = ok({
      id: "n",
      title: "Numbers",
      intent: "compare",
      mark: "table",
      fields: [
        { name: "name", type: "nominal" },
        { name: "revenue", type: "quantitative", unit: "$M" },
      ],
      rows: [{ name: "A very long company name that goes on and on past any column", revenue: 1200 }],
    }) as TableVisual;
    const row = tableLayout(t).rows[0];
    expect(row?.lines[1]).toHaveLength(1);
  });
});

describe("timelines wrap long events", () => {
  const flor = {
    id: "flor",
    title: "Patrick Flor: from band director to Flex's first CTO",
    intent: "sequence",
    fields: [
      { name: "date", type: "temporal" },
      { name: "event", type: "nominal" },
      { name: "source", type: "nominal" },
    ],
    encoding: { label: "event" },
    rows: [
      { date: "2012", event: "Band director; then moves into software", source: "His LinkedIn post" },
      {
        date: "2020-09",
        event: "CTO, Flex (then Flexbase, construction payments)",
        source: "Crunchbase",
      },
      { date: "2026", event: "VP", source: "The Org" },
    ],
  };

  it("wraps a label to two lines and sizes each row to its text", () => {
    const t = ok(flor) as TimelineVisual;
    const L = timelineLayout(t);
    const cto = L.rows.find((r) => r.label.join(" ").startsWith("CTO"));
    expect(cto?.label.length).toBe(2);
    expect(cto?.label.join(" ")).toBe("CTO, Flex (then Flexbase, construction payments)");
    const vp = L.rows.find((r) => r.label[0] === "VP");
    expect(cto?.h).toBeGreaterThan(vp?.h ?? 0);
    expect(L.bodyH).toBe(L.rows.reduce((a, r) => a + r.h, 0) + 8);
  });
});

describe("small multiples of different measures", () => {
  const growth = {
    id: "growth",
    title: "Payment volume ~10x in 16 months; headcount 28 to 110",
    intent: "trend",
    fields: [
      { name: "date", type: "temporal" },
      { name: "metric", type: "nominal" },
      { name: "value", type: "quantitative" },
    ],
    encoding: { x: "date", y: "value", facet: "metric" },
    rows: [
      { date: "2023-12", metric: "Employees", value: 28 },
      { date: "2024-12", metric: "Employees", value: 64 },
      { date: "2025-12", metric: "Employees", value: 80 },
      { date: "2026-07", metric: "Employees", value: 110 },
      { date: "2025-03", metric: "Annualized TPV ($B)", value: 1 },
      { date: "2025-12", metric: "Annualized TPV ($B)", value: 3 },
      { date: "2026-07", metric: "Annualized TPV ($B)", value: 10 },
    ],
  };

  it("gives each panel its own scale when their sizes differ more than fourfold", () => {
    const f = ok(growth) as FacetVisual;
    const L = facetLayout(f, visualSize(f).w);
    expect(L.shared).toBe(false);
    const tpv = f.panels.findIndex((p) => p.name.startsWith("Annualized"));
    expect(L.domains[tpv]?.max).toBeLessThanOrEqual(15);
    // TPV's latest value sits in the upper half of its own plot instead of lying flat along the floor
    const { last } = facetPath(f.panels[tpv]?.values ?? [], L, tpv);
    expect(last?.y).toBeLessThan(L.plotTop + (L.cellH - L.plotTop - 8) / 2);
  });

  it("steps over another panel's dates rather than breaking the line", () => {
    const f = ok(growth) as FacetVisual;
    const L = facetLayout(f, visualSize(f).w);
    const emp = f.panels.findIndex((p) => p.name === "Employees");
    expect(f.panels[emp]?.values).toContain(null); // 2025-03 is only on the TPV panel
    const { d } = facetPath(f.panels[emp]?.values ?? [], L, emp);
    expect(d.match(/M/g)).toHaveLength(1);
  });

  it("keeps one shared scale for panels of a similar size", () => {
    const similar = {
      ...growth,
      rows: growth.rows.map((r) => (r.metric === "Employees" ? r : { ...r, value: r.value * 10 })),
    };
    const f = ok(similar) as FacetVisual;
    expect(facetLayout(f, visualSize(f).w).shared).toBe(true);
  });
});

describe("bars with long ordered labels", () => {
  it("reads them top to bottom instead of clipping them under narrow columns", () => {
    const b = ok({
      id: "rounds",
      title: "Equity raised by round",
      intent: "compare",
      fields: [
        {
          name: "round",
          type: "ordinal",
          scale: ["Pre-seed", "Series A 2023", "Equity Mar 2025", "Series B Dec 2025"],
        },
        { name: "raised", type: "quantitative", unit: "$M" },
      ],
      rows: [
        { round: "Pre-seed", raised: 2.5 },
        { round: "Series A 2023", raised: 20 },
        { round: "Equity Mar 2025", raised: 25 },
        { round: "Series B Dec 2025", raised: 60 },
      ],
    }) as BarVisual;
    expect(b.orientation).toBe("horizontal");
    expect(b.categories[0]).toBe("Pre-seed"); // still in order
  });
});

describe("entities and deliverables wrap", () => {
  it("wraps an entity's subtitle and facts", () => {
    const r = parseObject("entity", {
      id: "leaders",
      title: "Leaders",
      items: [
        {
          id: "flor",
          kind: "person",
          name: "Patrick Flor",
          subtitle: "Your referrer. CTO Sep 2020 to Feb 2022, now VP, Head of Eng for Tools, Data, AI",
          attributes: { Before: "Groupon, Google, Volley (VP Eng)", Joined: "2020" },
        },
        { id: "x", kind: "person", name: "X", subtitle: "Short" },
      ],
    });
    if (!r.ok) throw new Error(r.error);
    const L = entityLayout(r.visual as EntityVisual);
    const flor = L.rows.find((x) => x.item.id === "flor");
    expect(flor?.sub?.length).toBeGreaterThan(1);
    expect(flor?.sub?.join(" ")).toBe(
      "Your referrer. CTO Sep 2020 to Feb 2022, now VP, Head of Eng for Tools, Data, AI",
    );
    expect(flor?.h).toBeGreaterThan(L.rows.find((x) => x.item.id === "x")?.h ?? 0);
  });

  it("wraps a deliverable's title, bottom line and steps, and grows to fit", () => {
    const base = { title: "Brief", goal: "", steps: [{ label: "Stack", status: "done" as const, t: 0 }] };
    const long = {
      title: "Flex (flex.one) company brief for a recruiter screen",
      goal: "Company context for a SWE recruiter screen tomorrow, referred by the first CTO",
      bottom: {
        line: "Flex: AI-native private bank for owner-operators; $70M B1 at ~$1.2B (Jul 2026), nine-figure run rate",
      },
      steps: [
        {
          label: "Culture, values and hiring process",
          status: "done" as const,
          note: "No public candidate reviews",
          t: 0,
        },
        { label: "Size, growth and recent news", status: "done" as const, t: 0 },
      ],
    };
    const a = deliverableLayout(base);
    const b = deliverableLayout(long);
    expect(b.title.join(" ")).toBe(long.title);
    expect(b.bottom.join(" ")).toBe(long.bottom.line);
    expect(b.steps[0]?.label.join(" ")).toBe("Culture, values and hiring process");
    expect(b.steps[0]?.note.join(" ")).toBe("No public candidate reviews");
    expect(b.steps[0]?.h).toBeGreaterThan(b.steps[1]?.h ?? 0);
    expect(b.h).toBe(b.headH + b.goalH + b.bottomH + b.steps.reduce((x, s) => x + s.h, 0) + 10);
    expect(b.h).toBeGreaterThan(a.h);
  });
});
