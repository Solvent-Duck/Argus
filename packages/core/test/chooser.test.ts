import { describe, expect, it } from "vitest";
import {
  type BarVisual,
  chooseView,
  type HeatmapVisual,
  type LineVisual,
  parseTime,
  parseView,
  statusTone,
  type TableVisual,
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
const RAG = (name: string): Field => ({ name, type: "ordinal", scale: ["red", "amber", "green"] });

const ok = (input: unknown) => {
  const r = chooseView(input);
  if (!r.ok) throw new Error(r.error);
  return r;
};
const years = (n: number, f: (i: number) => number) =>
  Array.from({ length: n }, (_, i) => ({ year: 2017 + i, value: f(i), ref: "https://example.com/series" }));

describe("parseView", () => {
  it("rejects values that don't match their field's type, with a fix", () => {
    const r = parseView(spec("compare", [N("company"), Q("revenue")], [{ company: "Acme", revenue: "$3M" }]));
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.error).toBe('rows.0.revenue: "$3M" must be a number (put units in the field\'s unit, not the value)');
  });

  it("checks field names, encodings, dates, scales and refs", () => {
    const r = parseView(
      spec(
        "status",
        [N("ws"), RAG("rating"), T("when")],
        [{ ws: "Legal", rating: "purple", when: "last week", other: 1, ref: "not a url" }],
        { encoding: { x: "nope" } },
      ),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/encoding\.x: "nope" is not one of the fields/);
      expect(r.error).toMatch(/rows\.0\.ref: must be an http\(s\) URL/);
      expect(r.error).toMatch(/rows\.0\.rating: "purple" is not in the field's scale/);
      expect(r.error).toMatch(/rows\.0\.when: "last week" is not a date/);
      expect(r.error).toMatch(/rows\.0\.other: not one of the fields/);
    }
  });

  it("takes a long source URL as a row's ref, while other cells stay short", () => {
    const url = `https://example.com/investor-relations/${"q".repeat(200 - 39)}`;
    expect(url).toHaveLength(200);
    const r = parseView(spec("compare", [N("company"), Q("capex")], [{ company: "Acme", capex: 3, ref: url }]));
    expect(r.ok && r.view.rows[0]?.ref).toBe(url);
    expect(r.ok && r.view.refs).toEqual([url]);
    const tooLong = parseView(spec("compare", [N("company")], [{ company: "x".repeat(121), ref: url }]));
    expect(!tooLong.ok && tooLong.error).toMatch(/^rows\.0\.company: /);
    const refTooLong = parseView(
      spec("compare", [N("company")], [{ company: "Acme", ref: `${url}${"q".repeat(301)}` }]),
    );
    expect(!refTooLong.ok && refTooLong.error).toMatch(/^rows\.0\.ref: /);
  });

  it("explains an unknown mark and how to ask for one", () => {
    const r = parseView(spec("flow", [N("a"), Q("b")], [{ a: "x", b: 1 }], { mark: "sankey" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/^mark: must be one of metric, bar, .*, facet; .* unmet/);
  });

  it("reads the date shapes agents write", () => {
    expect(parseTime(2024)?.s).toBe("2024");
    expect(parseTime("FY2024")?.s).toBe("FY2024");
    expect(parseTime("2024-Q3")?.s).toBe("2024 Q3");
    expect(parseTime("Q3 2024")?.s).toBe("2024 Q3");
    expect(parseTime("2024-03")?.s).toBe("Mar 2024");
    expect(parseTime("2024-03-31")?.s).toBe("Mar 31, 2024");
    expect(parseTime("2024-13")).toBeNull();
    const order = ["2024-Q1", "2023-12", "2024-02-15", "2023"].map((x) => parseTime(x)?.n ?? 0);
    expect([...order].sort((a, b) => a - b)).toEqual([order[3], order[1], order[0], order[2]]);
  });
});

describe("chooseView: the gallery", () => {
  const cases: { name: string; input: ReturnType<typeof spec>; mark: string }[] = [
    { name: "one number is a metric", input: spec("compare", [Q("arr", "$M")], [{ arr: 42 }]), mark: "metric" },
    {
      name: "categories compared are bars",
      input: spec(
        "compare",
        [N("company"), Q("capex")],
        [
          { company: "A", capex: 3 },
          { company: "B", capex: 9 },
          { company: "C", capex: 5 },
        ],
      ),
      mark: "bar",
    },
    {
      name: "a long series over time is a line",
      input: spec(
        "trend",
        [T("year"), Q("value")],
        years(8, (i) => 10 + i),
      ),
      mark: "line",
    },
    {
      name: "three points over time are bars",
      input: spec(
        "trend",
        [T("year"), Q("value")],
        years(3, (i) => 10 + i),
      ),
      mark: "bar",
    },
    {
      name: "several series over time are lines",
      input: spec(
        "trend",
        [T("year"), N("region"), Q("value")],
        ["East", "West", "North"].flatMap((region, k) => years(6, (i) => i * k).map((r) => ({ ...r, region }))),
      ),
      mark: "line",
    },
    {
      name: "a few distinct parts of a whole are a donut",
      input: spec(
        "composition",
        [N("payer"), Q("share", "%")],
        [
          { payer: "Commercial", share: 52 },
          { payer: "Medicare", share: 28 },
          { payer: "Medicaid", share: 14 },
          { payer: "Self-pay", share: 6 },
        ],
      ),
      mark: "arc",
    },
    {
      name: "parts too close to tell by angle are bars",
      input: spec(
        "composition",
        [N("segment"), Q("share", "%")],
        [
          { segment: "A", share: 26 },
          { segment: "B", share: 25 },
          { segment: "C", share: 24 },
          { segment: "D", share: 25 },
        ],
      ),
      mark: "bar",
    },
    {
      name: "status across two categories is a heatmap",
      input: spec(
        "status",
        [N("workstream"), N("dimension"), RAG("rating")],
        ["Financial", "Commercial", "Legal", "Tech"].flatMap((workstream, i) =>
          ["Revenue", "Margin", "Risk"].map((dimension, j) => ({
            workstream,
            dimension,
            rating: ["red", "amber", "green"][(i + j) % 3],
          })),
        ),
      ),
      mark: "heatmap",
    },
    {
      name: "a value for every pair is a heatmap",
      input: spec(
        "relationship",
        [N("payer"), N("state"), Q("rate", "$")],
        ["A", "B", "C"].flatMap((payer, i) =>
          ["CA", "NY", "TX", "FL"].map((state, j) => ({ payer, state, rate: i * 10 + j })),
        ),
      ),
      mark: "heatmap",
    },
    {
      name: "a wide record is a table",
      input: spec(
        "compare",
        [N("company"), N("hq"), Q("revenue", "$M"), Q("employees"), T("founded")],
        [
          { company: "A", hq: "Boston", revenue: 40, employees: 200, founded: 2012 },
          { company: "B", hq: "Austin", revenue: 25, employees: 90, founded: 2016 },
        ],
      ),
      mark: "table",
    },
    {
      name: "a ranking is sorted bars",
      input: spec(
        "rank",
        [N("candidate"), Q("fit")],
        ["A", "B", "C", "D", "E", "F", "G"].map((candidate, i) => ({ candidate, fit: (i * 37) % 11 })),
      ),
      mark: "bar",
    },
    {
      name: "a sequence of events is a timeline",
      input: spec(
        "sequence",
        [T("date"), N("event"), N("owner")],
        [
          { date: "2024-06-01", event: "LOI signed", owner: "Deal team" },
          { date: "2024-03-15", event: "First call", owner: "Partner" },
          { date: "2024-09-30", event: "Close", owner: "Legal" },
        ],
      ),
      mark: "timeline",
    },
    {
      name: "wide data (one column per year) is grouped bars",
      input: spec(
        "compare",
        [N("region"), Q("2023"), Q("2024")],
        [
          { region: "East", "2023": 4, "2024": 6 },
          { region: "West", "2023": 5, "2024": 3 },
        ],
      ),
      mark: "bar",
    },
  ];
  for (const c of cases)
    it(c.name, () => {
      expect(ok(c.input).mark).toBe(c.mark);
    });

  it("is deterministic", () => {
    for (const c of cases) expect(chooseView(c.input)).toEqual(chooseView(c.input));
  });
});

describe("chooseView: building", () => {
  it("sorts nominal bars by value and goes horizontal for many or long labels", () => {
    const r = ok(
      spec(
        "rank",
        [N("candidate"), Q("fit")],
        ["Alpha Health", "Beta Care", "Gamma", "Delta", "Epsilon", "Zeta"].map((candidate, i) => ({
          candidate,
          fit: i,
        })),
      ),
    );
    const v = r.visual as BarVisual;
    expect(v.categories[0]).toBe("Zeta");
    expect(v.series[0]?.values).toEqual([5, 4, 3, 2, 1, 0]);
    expect(v.orientation).toBe("horizontal");
  });

  it("keeps time in order on a line and leaves gaps for missing values", () => {
    const rows = years(5, (i) => i);
    rows.reverse();
    (rows[2] as { value: number | null }).value = null;
    const v = ok(spec("trend", [T("year"), Q("value", "%")], rows)).visual as LineVisual;
    expect(v.categories).toEqual(["2017", "2018", "2019", "2020", "2021"]);
    expect(v.series[0]?.values).toEqual([0, 1, null, 3, 4]);
    expect(v.unit).toBe("%");
  });

  it("colours status words by their meaning and orders the legend worst first", () => {
    const v = ok(
      spec(
        "status",
        [N("ws"), N("dim"), RAG("rating")],
        [
          { ws: "Legal", dim: "IP", rating: "green" },
          { ws: "Legal", dim: "Contracts", rating: "red" },
          { ws: "Tech", dim: "IP", rating: "amber" },
          { ws: "Tech", dim: "Contracts", rating: "green" },
        ],
      ),
    ).visual as HeatmapVisual;
    expect(v.scale).toBe("status");
    expect(v.legend.map((l) => l.tone)).toEqual(["critical", "warning", "good"]);
    const at = (ws: string, dim: string) =>
      v.yLabel === "ws"
        ? v.cells[v.rows.indexOf(ws)]?.[v.columns.indexOf(dim)]
        : v.cells[v.rows.indexOf(dim)]?.[v.columns.indexOf(ws)];
    expect(at("Legal", "Contracts")?.tone).toBe("critical");
    expect(at("Tech", "IP")?.tone).toBe("warning");
    expect(statusTone("At-Risk")).toBe("warning");
    expect(statusTone("high")).toBeNull();
  });

  it("ranks an ambiguous ordinal scale by position instead of guessing its meaning", () => {
    const v = ok(
      spec(
        "status",
        [N("a"), N("b"), { name: "fit", type: "ordinal", scale: ["low", "medium", "high"] }],
        [
          { a: "x", b: "p", fit: "low" },
          { a: "x", b: "q", fit: "high" },
          { a: "y", b: "p", fit: "medium" },
          { a: "y", b: "q", fit: "low" },
        ],
      ),
    ).visual as HeatmapVisual;
    expect(v.scale).toBe("ordinal");
    expect(v.legend.map((l) => l.level)).toEqual([0, 0.5, 1]);
  });

  it("keeps what the agent said: emphasis, refs, the deliverable and unmet", () => {
    const r = ok(
      spec(
        "compare",
        [N("company"), Q("capex")],
        [
          { company: "A", capex: 3, ref: "https://a.example/x" },
          { company: "B", capex: 9, ref: "https://b.example/y" },
        ],
        { emphasis: [{ where: { company: "B" }, note: "doubled" }], deliverable: "dd", unmet: "wanted a slope chart" },
      ),
    );
    expect(r.visual.view?.emphasis).toEqual([{ where: { company: "B" }, note: "doubled" }]);
    expect(r.visual.view?.refs).toEqual(["https://a.example/x", "https://b.example/y"]);
    expect(r.visual.view?.deliverable).toBe("dd");
    expect(r.visual.view?.unmet).toBe("wanted a slope chart");
  });

  it("marks emphasised table rows and sorts a ranked table", () => {
    const v = ok(
      spec(
        "rank",
        [N("name"), N("hq"), Q("score"), N("stage")],
        [
          { name: "A", hq: "x", score: 2, stage: "Seed" },
          { name: "B", hq: "y", score: 9, stage: "A" },
          { name: "C", hq: "z", score: 5, stage: "B" },
        ],
        { mark: "table", emphasis: [{ where: { name: "C" } }] },
      ),
    ).visual as TableVisual;
    expect(v.rows.map((r) => r.cells[0])).toEqual(["B", "C", "A"]);
    expect(v.rows.map((r) => r.emphasis)).toEqual([false, true, false]);
    expect(v.bars).toBe(2);
  });
});

describe("chooseView: the agent's mark", () => {
  const close = spec(
    "compare",
    [N("segment"), Q("n")],
    [
      { segment: "A", n: 10 },
      { segment: "B", n: 11 },
      { segment: "C", n: 12 },
    ],
  );

  it("rejects a mark that breaks a hard rule, naming the rule and the best fit", () => {
    const eight = spec(
      "composition",
      [N("part"), Q("n")],
      Array.from({ length: 8 }, (_, i) => ({ part: `p${i}`, n: i + 1 })),
      { mark: "arc" },
    );
    const r = chooseView(eight);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.error).toBe(
        "mark: arc takes 3-6 slices; part has 8. Best fit for this data: bar (x: part, y: n). Call again without mark, or fix the data.",
      );
  });

  it("keeps a valid mark that is close enough", () => {
    expect(ok({ ...close, mark: "table" }).mark).toBe("table");
  });

  it("swaps a valid mark that scores far below the best, and says why", () => {
    const r = ok({ ...close, mark: "arc" });
    expect(r.mark).toBe("bar");
    expect(r.warnings[0]).toMatch(/^asked for arc; drew bar because bars compare values by length/);
  });

  it("refuses repeated rows for a mark that needs one per cell, but still draws them as a table", () => {
    const dup = spec(
      "compare",
      [N("company"), Q("capex")],
      [
        { company: "A", capex: 3 },
        { company: "A", capex: 4 },
      ],
    );
    const asked = chooseView({ ...dup, mark: "bar" });
    expect(asked.ok).toBe(false);
    if (!asked.ok) expect(asked.error).toMatch(/rows repeat \(A\)/);
    expect(ok(dup).mark).toBe("table");
  });

  it("notes when a flow has no mark yet", () => {
    const r = ok(
      spec(
        "flow",
        [N("from"), N("to"), Q("usd")],
        [
          { from: "LP", to: "Fund", usd: 10 },
          { from: "Fund", to: "Co", usd: 8 },
        ],
      ),
    );
    expect(r.warnings.some((w) => /flows have no mark yet/.test(w))).toBe(true);
  });
});
