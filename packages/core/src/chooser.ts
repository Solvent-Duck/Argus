// The chooser: turns a validated view (data + intent, maybe a suggested mark) into something the canvas draws.
// Deterministic, in the spirit of Draco and CompassQL:
//  1. every mark proposes an encoding for the data, or says which hard rule rules it out;
//  2. soft rules score the valid candidates for the intent;
//  3. a valid requested mark wins unless it scores far below the best, and every swap is reported back.
// The agent controls what is shown and what is emphasised; the rules control how.

import {
  distinct,
  type Intent,
  MARKS,
  type Mark,
  matches,
  type NormField,
  type NormView,
  parseView,
  type Val,
} from "./view.ts";
import type {
  BarVisual,
  DonutVisual,
  FacetVisual,
  FunnelVisual,
  HeatCell,
  HeatmapVisual,
  LineVisual,
  MetricVisual,
  PointVisual,
  TableVisual,
  TimelineVisual,
  Tone,
  ViewMeta,
  Visual,
  WaterfallVisual,
} from "./visual.ts";

/** A mark with its encoding: `x` the category or axis, `ys` the numeric fields, `color` the series or cell value. */
export interface Candidate {
  mark: Mark;
  x?: string;
  /** heatmaps: the second axis; points: the y number */
  y?: string;
  color?: string;
  /** points and timelines: the field that names each mark */
  label?: string;
  /** small multiples: the field that splits the panels */
  facet?: string;
  /** timelines: the end date and the second line */
  end?: string;
  detail?: string;
  ys: string[];
  score: number;
  /** soft-rule notes about this candidate, shown to the agent if it is chosen */
  notes: string[];
}
type Try = { ok: true; c: Omit<Candidate, "score" | "notes"> } | { ok: false; reason: string };

export const LIMITS = {
  barCategories: 20,
  barSeries: 5,
  lineSeries: 8,
  arcMin: 3,
  arcMax: 6,
  heatCols: 16,
  heatRows: 24,
  sparkMax: 60,
  /** rows a table keeps in state; `total` still counts them all */
  tableKeep: 100,
  /** colours a scatter can keep apart (the palette's first three slots pass every pair) */
  pointSeries: 3,
  points: 300,
  waterfallSteps: 12,
  funnelMin: 3,
  funnelMax: 8,
  timelineEvents: 40,
  facetPanels: 12,
} as const;

/** How well each mark serves each intent, before the data's own adjustments. */
const BASE: Record<Intent, Record<Mark, number>> = {
  compare: {
    metric: 0.5,
    bar: 3,
    line: 1,
    area: 0,
    arc: 0.5,
    heatmap: 1.5,
    table: 1,
    point: 0.5,
    waterfall: 0.5,
    funnel: 1,
    timeline: 0,
    facet: 1,
  },
  trend: {
    metric: 1,
    line: 3,
    area: 2,
    bar: 1.5,
    heatmap: 1,
    table: 0.5,
    arc: 0,
    point: 0.5,
    waterfall: 0.5,
    funnel: 0,
    timeline: 0.5,
    facet: 2,
  },
  composition: {
    arc: 2.5,
    bar: 2.2,
    area: 1,
    table: 0.5,
    heatmap: 0.5,
    line: 0,
    metric: 0,
    point: 0,
    waterfall: 1.5,
    funnel: 0.5,
    timeline: 0,
    facet: 0.5,
  },
  distribution: {
    bar: 2.5,
    table: 1,
    line: 1,
    heatmap: 1,
    arc: 0.5,
    area: 0.5,
    metric: 0,
    point: 2,
    waterfall: 0,
    funnel: 0.5,
    timeline: 0,
    facet: 0.5,
  },
  relationship: {
    heatmap: 2.5,
    table: 1.5,
    bar: 1,
    line: 0.5,
    area: 0,
    arc: 0,
    metric: 0,
    point: 3,
    waterfall: 0,
    funnel: 0,
    timeline: 0,
    facet: 0.5,
  },
  flow: {
    table: 1,
    bar: 1,
    heatmap: 1,
    line: 0.5,
    area: 0.5,
    arc: 0,
    metric: 0,
    point: 0,
    waterfall: 2.5,
    funnel: 3,
    timeline: 0.5,
    facet: 0,
  },
  status: {
    heatmap: 3,
    table: 2.5,
    bar: 1,
    metric: 1,
    arc: 0.5,
    line: 0,
    area: 0,
    point: 0,
    waterfall: 0,
    funnel: 0.5,
    timeline: 0.5,
    facet: 0.5,
  },
  sequence: {
    table: 2,
    line: 1.5,
    bar: 1,
    heatmap: 0.5,
    area: 0.5,
    arc: 0,
    metric: 0,
    point: 0,
    waterfall: 1,
    funnel: 1.5,
    timeline: 3,
    facet: 0.5,
  },
  rank: {
    bar: 3,
    table: 2,
    heatmap: 0.5,
    arc: 0.5,
    line: 0,
    area: 0,
    metric: 0,
    point: 0.5,
    waterfall: 0,
    funnel: 0.5,
    timeline: 0,
    facet: 0,
  },
};
/** A valid requested mark gets this much; it is replaced only when the best scores more than `SWAP_GAP` above it. */
const REQUEST_BONUS = 1.5;
const SWAP_GAP = 2;

const WHY: Record<Mark, string> = {
  metric: "it is one number",
  bar: "bars compare values by length",
  line: "a line shows change over an ordered x",
  area: "an area shows one series' volume over time",
  arc: "a donut shows a few parts of one whole",
  heatmap: "a heatmap shows a value for every pair of two categories",
  table: "a table keeps every field readable",
  point: "points show how two numbers relate",
  waterfall: "a waterfall shows how steps add up from one total to another",
  funnel: "a funnel shows how many make it through each stage",
  timeline: "a timeline puts dated events in order",
  facet: "small multiples keep many series apart on one scale",
};

export type ChooseView =
  | { ok: true; visual: Visual; mark: Mark; warnings: string[]; candidates: Candidate[] }
  | { ok: false; error: string };

/** Validates a `present_view` input and resolves it to a drawable visual. */
export function chooseView(input: unknown): ChooseView {
  const p = parseView(input);
  if (!p.ok) return p;
  const v = p.view;
  const spec = v.spec;
  const tries = MARKS.map((mark) => ({ mark, t: propose(mark, v) }));
  const candidates: Candidate[] = [];
  for (const { mark, t } of tries) {
    if (!t.ok) continue;
    const { score, notes } = rate(t.c, v);
    candidates.push({ ...t.c, score: score + (mark === spec.mark ? REQUEST_BONUS : 0), notes });
  }
  candidates.sort((a, b) => b.score - a.score || MARKS.indexOf(a.mark) - MARKS.indexOf(b.mark));

  const warnings: string[] = [];
  let chosen = candidates[0] as Candidate; // table always proposes
  if (spec.mark) {
    const asked = tries.find((x) => x.mark === spec.mark)?.t;
    if (asked && !asked.ok) {
      const alt = candidates[0];
      return {
        ok: false,
        error: `mark: ${asked.reason}. Best fit for this data: ${alt ? describe(alt) : "table"}. Call again without mark, or fix the data.`,
      };
    }
    const mine = candidates.find((c) => c.mark === spec.mark);
    if (mine && chosen.mark !== mine.mark && chosen.score - mine.score <= SWAP_GAP) chosen = mine;
    else if (mine && chosen.mark !== mine.mark)
      warnings.push(`asked for ${mine.mark}; drew ${chosen.mark} because ${WHY[chosen.mark]} and ${weak(mine, v)}`);
  }
  warnings.push(...chosen.notes);
  if (spec.intent === "flow" && !spec.unmet && chosen.mark !== "waterfall" && chosen.mark !== "funnel")
    warnings.push(`flows have no mark yet; drawn as ${chosen.mark}. Say what you wanted in unmet`);

  const meta: ViewMeta = {
    intent: spec.intent,
    ...(spec.mark ? { requested: spec.mark } : {}),
    ...(chosen.x ? { x: chosen.x } : {}),
    ...(chosen.color ? { color: chosen.color } : {}),
    emphasis: spec.emphasis ?? [],
    warnings,
    ...(spec.unmet ? { unmet: spec.unmet } : {}),
    ...(spec.deliverable ? { deliverable: spec.deliverable } : {}),
    refs: v.refs,
  };
  return { ok: true, visual: build(chosen, v, meta), mark: chosen.mark, warnings, candidates };
}

/** "heatmap (x: dimension, y: workstream, color: rating)" */
export function describe(c: Pick<Candidate, "mark" | "x" | "y" | "color" | "label" | "facet" | "ys">): string {
  const parts = [
    c.x && `x: ${c.x}`,
    c.y && `y: ${c.y}`,
    c.mark !== "heatmap" && c.ys.length ? `y: ${c.ys.join(", ")}` : "",
    c.color && `color: ${c.color}`,
    c.label && `label: ${c.label}`,
    c.facet && `facet: ${c.facet}`,
  ].filter(Boolean);
  return parts.length ? `${c.mark} (${parts.join(", ")})` : c.mark;
}

// ---------- 1. hard rules: what each mark can draw ----------

const isDiscrete = (f: NormField) => f.type === "nominal" || f.type === "ordinal";
const fieldsOf = (v: NormView, pred: (f: NormField) => boolean) => v.fields.filter(pred).map((f) => f.name);

function propose(mark: Mark, v: NormView): Try {
  switch (mark) {
    case "metric":
      return metric(v);
    case "bar":
      return series(v, "bar");
    case "line":
    case "area":
      return series(v, mark);
    case "arc":
      return arc(v);
    case "heatmap":
      return heatmap(v);
    case "table":
      return { ok: true, c: { mark: "table", ys: fieldsOf(v, (f) => f.type === "quantitative") } };
    case "point":
      return point(v);
    case "waterfall":
    case "funnel":
      return stages(v, mark);
    case "timeline":
      return timeline(v);
    case "facet":
      return facet(v);
  }
}

const fail = (reason: string): Try => ({ ok: false, reason });

function point(v: NormView): Try {
  const enc = v.spec.encoding ?? {};
  const qs = fieldsOf(v, (f) => f.type === "quantitative");
  const x = enc.x ?? qs[0];
  const y = enc.y ?? qs.find((q) => q !== x);
  if (!x || !y) return fail("point needs two quantitative fields, one for x and one for y");
  if (x === y) return fail("point needs two different numbers for x and y");
  if (v.byName.get(x)?.type !== "quantitative" || v.byName.get(y)?.type !== "quantitative")
    return fail("point needs numbers on both x and y");
  const n = v.rows.filter((r) => r.values[x]?.n != null && r.values[y]?.n != null).length;
  if (n < 3) return fail("point needs at least 3 rows with both numbers");
  if (n > LIMITS.points) return fail(`point takes at most ${LIMITS.points} points; there are ${n}`);
  const discrete = v.fields.filter(isDiscrete).map((f) => f.name);
  // a field with a different value on every row names the points; one with a few values colours them
  const label = enc.label ?? discrete.find((f) => distinct(v, f).length === v.rows.length);
  const color = enc.color ?? discrete.find((f) => f !== label && distinct(v, f).length > 1);
  if (color && distinct(v, color).length > LIMITS.pointSeries)
    return fail(
      `point takes at most ${LIMITS.pointSeries} colours (more can't be told apart); ${color} has ${distinct(v, color).length}. Facet, or fold the rest into Other`,
    );
  return { ok: true, c: { mark: "point", x, y, ys: [], ...(label ? { label } : {}), ...(color ? { color } : {}) } };
}

/** Waterfalls and funnels: ordered steps with one number each. */
function stages(v: NormView, mark: "waterfall" | "funnel"): Try {
  const n = numeric(v);
  if ("reason" in n) return fail(`${mark} needs ${n.reason.replace("there is ", "")}`);
  if (n.ys.length !== 1) return fail(`${mark} takes one quantitative field (give encoding.y)`);
  const y = n.ys[0] as string;
  const enc = v.spec.encoding ?? {};
  const x = enc.x ?? v.fields.find(isDiscrete)?.name;
  if (!x) return fail(`${mark} needs a field that names each ${mark === "funnel" ? "stage" : "step"}`);
  if (!isDiscrete(v.byName.get(x) as NormField)) return fail(`${mark} steps (${x}) must be categories, in order`);
  if (v.fields.some((f) => f.name !== x && isDiscrete(f) && distinct(v, f.name).length > 1))
    return fail(`${mark} takes one series; there is a second category field`);
  if (duplicate(v, [x])) return fail(`rows repeat ${x} values; give one row per step`);
  const vals = distinct(v, x).map((xv) => v.rows.find((r) => r.values[x]?.s === xv.s)?.values[y]?.n ?? null);
  if (vals.some((z) => z === null)) return fail(`every ${mark} step needs a number`);
  const k = vals.length;
  if (mark === "waterfall") {
    if (k < 3 || k > LIMITS.waterfallSteps)
      return fail(`waterfall takes 3-${LIMITS.waterfallSteps} steps; ${x} has ${k}`);
  } else {
    if (k < LIMITS.funnelMin || k > LIMITS.funnelMax)
      return fail(`funnel takes ${LIMITS.funnelMin}-${LIMITS.funnelMax} stages; ${x} has ${k}`);
    if (vals.some((z) => (z ?? 0) < 0)) return fail("funnel stages cannot be negative");
    if (vals.some((z, i) => i > 0 && (z ?? 0) > (vals[i - 1] ?? 0)))
      return fail("a funnel only narrows: each stage must be no larger than the one before");
  }
  return { ok: true, c: { mark, x, ys: [y] } };
}

/** Whether signed steps bridge the first value to the last: first + the middle = last. */
export function isBridge(vals: number[]): boolean {
  if (vals.length < 3) return false;
  const first = vals[0] as number;
  const last = vals.at(-1) as number;
  const mid = vals.slice(1, -1).reduce((a, b) => a + b, 0);
  const scale = Math.max(...vals.map(Math.abs), 1e-9);
  return Math.abs(first + mid - last) <= scale * 0.005;
}

function timeline(v: NormView): Try {
  const enc = v.spec.encoding ?? {};
  const times = fieldsOf(v, (f) => f.type === "temporal");
  const t = enc.x ?? times[0];
  if (!t) return fail("timeline needs a temporal field");
  if (v.byName.get(t)?.type !== "temporal") return fail(`timeline needs dates on x; ${t} is not temporal`);
  const end = times.find((f) => f !== t);
  const discrete = v.fields.filter(isDiscrete).map((f) => f.name);
  const label = enc.label ?? discrete[0];
  if (!label) return fail("timeline needs a field that names each event");
  const detail = discrete.find((f) => f !== label);
  if (v.rows.length > LIMITS.timelineEvents)
    return fail(`timeline takes at most ${LIMITS.timelineEvents} events; there are ${v.rows.length}`);
  return {
    ok: true,
    c: { mark: "timeline", x: t, label, ys: [], ...(end ? { end } : {}), ...(detail ? { detail } : {}) },
  };
}

function facet(v: NormView): Try {
  const n = numeric(v);
  if ("reason" in n) return fail(`facet needs ${n.reason.replace("there is ", "")}`);
  if (n.ys.length !== 1) return fail("facet takes one quantitative field (give encoding.y)");
  const enc = v.spec.encoding ?? {};
  const x = enc.x ?? fieldsOf(v, (f) => f.type === "temporal")[0] ?? fieldsOf(v, (f) => f.type === "ordinal")[0];
  if (!x) return fail("facet draws small line charts, so it needs a temporal or ordinal x field");
  const xf = v.byName.get(x) as NormField;
  if (xf.type !== "temporal" && xf.type !== "ordinal")
    return fail(`facet needs a temporal or ordinal x; ${x} is ${xf.type}`);
  if (distinct(v, x).length < 2) return fail(`facet needs at least two ${x} values`);
  const by = enc.facet ?? v.fields.find((f) => f.name !== x && isDiscrete(f) && distinct(v, f.name).length > 1)?.name;
  if (!by) return fail("facet needs a category field to split the panels by (encoding.facet)");
  if (by === x) return fail("facet and x must be different fields");
  const k = distinct(v, by).length;
  if (k < 2 || k > LIMITS.facetPanels) return fail(`facet takes 2-${LIMITS.facetPanels} panels; ${by} has ${k}`);
  const dup = duplicate(v, [x, by]);
  if (dup) return fail(`rows repeat ${dup}; give one row per ${x} and ${by}`);
  return { ok: true, c: { mark: "facet", x, facet: by, ys: n.ys } };
}

/** The numeric fields the view plots: `encoding.y` if given, else every quantitative field. */
function numeric(v: NormView): { ys: string[] } | { reason: string } {
  const y = v.spec.encoding?.y;
  if (y) {
    if (v.byName.get(y)?.type !== "quantitative") return { reason: `y (${y}) must be a quantitative field` };
    return { ys: [y] };
  }
  const ys = fieldsOf(v, (f) => f.type === "quantitative");
  return ys.length ? { ys } : { reason: "there is no quantitative field to measure" };
}

function metric(v: NormView): Try {
  const n = numeric(v);
  if ("reason" in n) return { ok: false, reason: `metric needs a number: ${n.reason}` };
  if (v.rows.length === 1) return { ok: true, c: { mark: "metric", ys: n.ys.slice(0, 1) } };
  const t = fieldsOf(v, (f) => f.type === "temporal")[0];
  const others = v.fields.filter((f) => f.name !== t && isDiscrete(f) && distinct(v, f.name).length > 1);
  if (
    t &&
    n.ys.length === 1 &&
    !others.length &&
    v.rows.length <= LIMITS.sparkMax &&
    distinct(v, t).length === v.rows.length
  )
    return { ok: true, c: { mark: "metric", x: t, ys: n.ys } };
  return { ok: false, reason: "metric shows one number: give one row, or one number over time" };
}

function series(v: NormView, mark: "bar" | "line" | "area"): Try {
  const n = numeric(v);
  if ("reason" in n) return { ok: false, reason: `${mark} needs ${n.reason.replace("there is ", "")}` };
  const enc = v.spec.encoding ?? {};
  const line = mark !== "bar";
  // x: the category (bars) or the ordered axis (lines)
  let x = enc.x;
  if (!x)
    x = line
      ? (fieldsOf(v, (f) => f.type === "temporal")[0] ?? fieldsOf(v, (f) => f.type === "ordinal")[0])
      : (fieldsOf(v, (f) => f.type === "nominal")[0] ??
        fieldsOf(v, (f) => f.type === "ordinal")[0] ??
        fieldsOf(v, (f) => f.type === "temporal")[0]);
  if (!x) {
    const noms = fieldsOf(v, (f) => f.type === "nominal");
    if (!line) return { ok: false, reason: "bar needs a category field for x" };
    return {
      ok: false,
      reason: noms.length
        ? `${mark} needs a temporal or ordinal x; ${noms.join(", ")} ${noms.length === 1 ? "is" : "are"} nominal (bars compare categories)`
        : `${mark} needs a temporal or ordinal x field`,
    };
  }
  const xf = v.byName.get(x) as NormField;
  if (xf.type === "quantitative")
    return { ok: false, reason: `x (${x}) is a number; ${mark} needs categories or dates on x` };
  if (line && xf.type === "nominal")
    return { ok: false, reason: `${mark} needs a temporal or ordinal x; ${x} is nominal (bars compare categories)` };
  const xs = distinct(v, x);
  if (!line && xs.length > LIMITS.barCategories)
    return { ok: false, reason: `bar takes at most ${LIMITS.barCategories} categories; ${x} has ${xs.length}` };
  if (line && xs.length < 2) return { ok: false, reason: `${mark} needs at least two ${x} values` };

  // series: a color field (long data) or several numeric fields (wide data)
  let color = enc.color;
  if (!color && n.ys.length === 1)
    color = v.fields.find(
      (f) =>
        f.name !== x &&
        f.name !== enc.facet && // a field the agent asked to split by is not a colour
        (isDiscrete(f) || f.type === "temporal") &&
        distinct(v, f.name).length > 1,
    )?.name;
  if (color && color === x) return { ok: false, reason: "x and color must be different fields" };
  if (color && v.byName.get(color)?.type === "quantitative")
    return { ok: false, reason: `color (${color}) must be a category for ${mark} series` };
  if (color && n.ys.length > 1) return { ok: false, reason: "with a color field, give one quantitative field as y" };
  // one axis: wide series share a scale only when they share a unit
  if (!color && new Set(n.ys.map((y) => v.byName.get(y)?.unit ?? "")).size > 1)
    return {
      ok: false,
      reason: `${n.ys.join(" and ")} have different units; one axis can't hold both (give encoding.y)`,
    };
  const count = color ? distinct(v, color).length : n.ys.length;
  const max = mark === "bar" ? LIMITS.barSeries : mark === "area" ? 1 : LIMITS.lineSeries;
  if (count > max)
    return {
      ok: false,
      reason:
        mark === "area"
          ? "area takes one series; use line for several"
          : `${mark} takes at most ${max} series; there are ${count} (facet, or fold the rest into Other)`,
    };
  const dup = duplicate(v, [x, ...(color ? [color] : [])]);
  if (dup)
    return {
      ok: false,
      reason: `rows repeat ${dup}; give one row per ${color ? `${x} and ${color}` : x}, or aggregate first`,
    };
  if (mark === "bar" && xs.length * count < 2)
    return { ok: false, reason: "a bar chart needs at least two bars; for one number use metric" };
  if (mark === "bar" && v.spec.stack && n.ys.some((y) => v.rows.some((r) => (r.values[y]?.n ?? 0) < 0)))
    return { ok: false, reason: "stacked bars cannot have negative values" };
  return { ok: true, c: { mark, x, ys: n.ys, ...(color ? { color } : {}) } };
}

function arc(v: NormView): Try {
  const n = numeric(v);
  if ("reason" in n) return { ok: false, reason: `arc needs ${n.reason.replace("there is ", "")}` };
  if (n.ys.length !== 1) return { ok: false, reason: "arc takes one quantitative field (give encoding.y)" };
  const enc = v.spec.encoding ?? {};
  const cats = v.fields.filter((f) => isDiscrete(f) && distinct(v, f.name).length > 1);
  const x = enc.color ?? enc.x ?? cats[0]?.name;
  if (!x) return { ok: false, reason: "arc needs a category field for its slices" };
  if (cats.some((f) => f.name !== x))
    return { ok: false, reason: "arc divides one whole; there is a second category field" };
  const k = distinct(v, x).length;
  if (k < LIMITS.arcMin || k > LIMITS.arcMax)
    return { ok: false, reason: `arc takes ${LIMITS.arcMin}-${LIMITS.arcMax} slices; ${x} has ${k}` };
  const y = n.ys[0] as string;
  if (duplicate(v, [x])) return { ok: false, reason: `rows repeat ${x} values; give one row per slice` };
  if (v.rows.some((r) => (r.values[y]?.n ?? 0) < 0)) return { ok: false, reason: "arc slices cannot be negative" };
  if (!v.rows.some((r) => (r.values[y]?.n ?? 0) > 0))
    return { ok: false, reason: "at least one slice must be above zero" };
  return { ok: true, c: { mark: "arc", x, ys: [y] } };
}

function heatmap(v: NormView): Try {
  const enc = v.spec.encoding ?? {};
  const axes = v.fields.filter((f) => f.type !== "quantitative" && distinct(v, f.name).length > 0).map((f) => f.name);
  // the value: a number, else the ordinal that reads as status (red/amber/green), else the last ordinal
  const ordinals = v.fields.filter((f) => f.type === "ordinal" && f.name !== enc.x && f.name !== enc.y);
  const value =
    enc.color ??
    fieldsOf(v, (f) => f.type === "quantitative")[0] ??
    (
      ordinals.find((f) => (f.scale ?? distinct(v, f.name).map((z) => z.s)).every((w) => statusTone(w))) ??
      ordinals.at(-1)
    )?.name;
  if (!value) return { ok: false, reason: "heatmap needs a value per cell: a quantitative or ordinal field" };
  const vf = v.byName.get(value) as NormField;
  if (vf.type !== "quantitative" && vf.type !== "ordinal")
    return { ok: false, reason: `the cell value (${value}) must be quantitative or ordinal` };
  const free = axes.filter((a) => a !== value && a !== enc.x && a !== enc.y);
  const x = enc.x ?? free.shift();
  const y = enc.y ?? free.shift();
  if (!x || !y) return { ok: false, reason: "heatmap needs two category or date fields for its axes, and one value" };
  if (x === y || x === value || y === value)
    return { ok: false, reason: "heatmap axes and value must be three different fields" };
  if (v.byName.get(x)?.type === "quantitative" || v.byName.get(y)?.type === "quantitative")
    return { ok: false, reason: "heatmap axes must be categories or dates, not numbers" };
  // the axis with more values runs down the side, where labels have room
  let [cx, cy] = [x, y];
  if (!enc.x && !enc.y && distinct(v, cx).length > distinct(v, cy).length) [cx, cy] = [cy, cx];
  const nc = distinct(v, cx).length;
  const nr = distinct(v, cy).length;
  if (nc > LIMITS.heatCols)
    return { ok: false, reason: `heatmap takes at most ${LIMITS.heatCols} columns; ${cx} has ${nc}` };
  if (nr > LIMITS.heatRows)
    return { ok: false, reason: `heatmap takes at most ${LIMITS.heatRows} rows; ${cy} has ${nr}` };
  const dup = duplicate(v, [cx, cy]);
  if (dup) return { ok: false, reason: `rows repeat ${dup}; give one row per cell` };
  return { ok: true, c: { mark: "heatmap", x: cx, y: cy, color: value, ys: [] } };
}

/** The first repeated combination of these fields' values, as text, or null. */
function duplicate(v: NormView, keys: string[]): string | null {
  const seen = new Set<string>();
  for (const r of v.rows) {
    const k = keys.map((f) => r.values[f]?.s ?? "∅").join(" · ");
    if (seen.has(k)) return `(${k})`;
    seen.add(k);
  }
  return null;
}

// ---------- 2. soft rules: how well a valid candidate serves the intent ----------

function rate(c: Omit<Candidate, "score" | "notes">, v: NormView): { score: number; notes: string[] } {
  const intent = v.spec.intent;
  let s = BASE[intent][c.mark];
  const notes: string[] = [];
  // a mark that leaves fields out says less than the data does (a table never drops one)
  const used = new Set([c.x, c.y, c.color, c.label, c.facet, c.end, c.detail, ...c.ys].filter(Boolean));
  const dropped = c.mark === "table" ? [] : v.fields.filter((f) => !used.has(f.name)).map((f) => f.name);
  if (dropped.length) {
    s -= 0.75 * dropped.length;
    notes.push(`leaves out ${dropped.join(", ")}`);
  }
  const nx = c.x ? distinct(v, c.x).length : 0;
  const nseries = c.color ? distinct(v, c.color).length : c.ys.length;
  switch (c.mark) {
    case "metric":
      // one number is a metric; a series shrinks to its latest value, which only a status view wants
      s += v.rows.length === 1 ? 3 : intent === "status" ? 1 : intent === "trend" ? 0 : -0.5;
      break;
    case "bar":
      if (nx > 12) {
        s -= 0.5;
        notes.push(`${nx} categories is a lot to read; consider the top 10 and an Other`);
      }
      if (nseries > 3) s -= 0.5;
      if (c.x && v.byName.get(c.x)?.type === "temporal" && nx > 12) s -= 1;
      // grouped bars with most pairs missing draw a field of zeros
      if (c.color && v.rows.length < nx * nseries * 0.75) s -= 1.5;
      break;
    case "line":
    case "area":
      if (nx < 4) s -= 2; // a few points read better as bars
      if (nseries > 5) {
        s -= 1.5;
        notes.push(`${nseries} lines overlap; small multiples (facet) keep them apart`);
      }
      if (c.mark === "area") s -= 0.3;
      break;
    case "arc": {
      const vals = v.rows.map((r) => r.values[c.ys[0] as string]?.n ?? 0).filter((x) => x > 0);
      if (vals.length && Math.max(...vals) / Math.min(...vals) < 1.25) s -= 1.5; // angles hide close values
      break;
    }
    case "heatmap": {
      const cells = distinct(v, c.x as string).length * distinct(v, c.y as string).length;
      if (cells < 4) s -= 1;
      if (v.rows.length / cells < 0.5) s -= 1;
      break;
    }
    case "table":
      if (v.fields.length >= 4) s += 1;
      if (v.fields.length <= 2 && c.ys.length) s -= 0.5;
      break;
    case "waterfall": {
      const vals = distinct(v, c.x as string).map(
        (xv) => v.rows.find((r) => r.values[c.x as string]?.s === xv.s)?.values[c.ys[0] as string]?.n ?? 0,
      );
      // a true bridge (start, steps, end) is what a waterfall is for; loose contributions much less so
      s += isBridge(vals) ? 1 : -1.5;
      break;
    }
    case "timeline":
      if (v.rows.length > 20) s -= 0.5;
      break;
    case "facet": {
      const k = distinct(v, c.facet as string).length;
      if (k > 5) s += 1;
      if (k <= 3) s -= 1; // a few lines share one chart better
      if (v.spec.encoding?.facet) s += REQUEST_BONUS;
      break;
    }
  }
  return { score: s, notes };
}

/** Why a requested mark lost, for the warning. */
function weak(c: Candidate, v: NormView): string {
  if (c.mark === "line" || c.mark === "area") return `${c.x} has only ${distinct(v, c.x as string).length} values`;
  if (c.mark === "arc") return "its slices are too close to tell apart by angle";
  return `${c.mark} fits a ${v.spec.intent} view poorly here`;
}

// ---------- 3. build the drawable ----------

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

function unitOf(v: NormView, ys: string[]): string | undefined {
  const units = new Set(ys.map((y) => v.byName.get(y)?.unit));
  return units.size === 1 ? [...units][0] : undefined;
}

/** The series of a bar or line candidate: one per color value, or one per numeric field. */
function seriesOf(c: Candidate, v: NormView, xs: Val[]): { name: string; values: (number | null)[]; ref?: string }[] {
  const x = c.x as string;
  const at = (rows: typeof v.rows, y: string) =>
    xs.map((xv) => rows.find((r) => r.values[x]?.s === xv.s)?.values[y]?.n ?? null);
  const oneRef = (rows: typeof v.rows) => {
    const refs = new Set(rows.map((r) => r.ref));
    const [only] = [...refs];
    return refs.size === 1 && only ? { ref: only } : {};
  };
  if (c.color) {
    const y = c.ys[0] as string;
    return distinct(v, c.color).map((cv) => {
      const rows = v.rows.filter((r) => r.values[c.color as string]?.s === cv.s);
      return { name: cv.s, values: at(rows, y), ...oneRef(rows) };
    });
  }
  return c.ys.map((y) => ({ name: y, values: at(v.rows, y), ...oneRef(v.rows) }));
}

function build(c: Candidate, v: NormView, view: ViewMeta): Visual {
  const { id, title, note } = v.spec;
  const head = { id, title, ...(note ? { note } : {}) };
  const unit = unitOf(v, c.ys);
  switch (c.mark) {
    case "metric": {
      const y = c.ys[0] as string;
      if (!c.x) {
        const r = v.rows[0];
        const n = r?.values[y]?.n;
        const m: MetricVisual = {
          kind: "metric",
          ...head,
          value: n ?? "n/a",
          ...(unit ? { unit } : {}),
          ...(r?.ref ? { ref: r.ref } : {}),
        };
        return { ...m, view };
      }
      const pts = distinct(v, c.x).map((xv) => ({
        label: xv.s,
        n: v.rows.find((r) => r.values[c.x as string]?.s === xv.s)?.values[y]?.n ?? null,
      }));
      const known = pts.filter((p): p is { label: string; n: number } => p.n !== null);
      const last = known.at(-1);
      const prev = known.at(-2);
      const m: MetricVisual = {
        kind: "metric",
        ...head,
        value: last?.n ?? "n/a",
        ...(unit ? { unit } : {}),
        ...(last && prev
          ? {
              delta: {
                value: last.n - prev.n,
                ...(unit ? { unit } : {}),
                label: clip(`vs ${prev.label}`, 40),
                good: "up",
              },
            }
          : {}),
        ...(known.length >= 2 ? { spark: known.map((p) => p.n) } : {}),
      };
      return { ...m, view };
    }
    case "bar": {
      let xs = distinct(v, c.x as string);
      const xf = v.byName.get(c.x as string) as NormField;
      let series = seriesOf(c, v, xs);
      // nominal categories read best sorted by value, unless the series are parts the reader compares across
      if (xf.type === "nominal" && series.length === 1 && v.spec.intent !== "composition") {
        const s0 = series[0] as (typeof series)[number];
        const order = xs.map((_, i) => i).sort((a, b) => (s0.values[b] ?? 0) - (s0.values[a] ?? 0));
        xs = order.map((i) => xs[i] as Val);
        series = series.map((s) => ({ ...s, values: order.map((i) => s.values[i] ?? null) }));
      }
      const stacked = v.spec.stack ?? (v.spec.intent === "composition" && series.length > 1);
      const longest = Math.max(...xs.map((x) => x.s.length));
      // ordered categories read left to right, unless their names are too long for a column's width, when they
      // read top to bottom instead
      const orientation =
        xf.type === "temporal" || (xf.type === "ordinal" && xs.length <= 12 && longest * xs.length <= 60)
          ? "vertical"
          : xs.length > 5 || longest > 8
            ? "horizontal"
            : "vertical";
      if (series.some((s) => s.values.includes(null))) view.warnings.push("missing values are drawn as zero");
      const b: BarVisual = {
        kind: "bar",
        ...head,
        categories: xs.map((x) => clip(x.s, 40)),
        series: series.map((s) => ({
          name: clip(s.name, 40),
          values: s.values.map((n) => n ?? 0),
          ...(s.ref ? { ref: s.ref } : {}),
        })),
        stacked,
        orientation,
        ...(unit ? { unit } : {}),
      };
      return { ...b, view };
    }
    case "line":
    case "area": {
      const xs = distinct(v, c.x as string);
      const l: LineVisual = {
        kind: "line",
        ...head,
        categories: xs.map((x) => x.s),
        series: seriesOf(c, v, xs).map(({ name, values }) => ({ name, values })),
        ...(unit ? { unit } : {}),
        area: c.mark === "area",
        view,
      };
      return l;
    }
    case "arc": {
      const y = c.ys[0] as string;
      const slices = distinct(v, c.x as string)
        .map((xv) => {
          const r = v.rows.find((row) => row.values[c.x as string]?.s === xv.s);
          return { label: clip(xv.s, 40), value: r?.values[y]?.n ?? 0, ...(r?.ref ? { ref: r.ref } : {}) };
        })
        .sort((a, b) => b.value - a.value);
      const d: DonutVisual = { kind: "donut", ...head, slices, ...(unit ? { unit } : {}) };
      return { ...d, view };
    }
    case "heatmap":
      return buildHeatmap(c, v, view);
    case "table":
      return buildTable(v, view);
    case "point":
      return buildPoint(c, v, view);
    case "waterfall":
      return buildWaterfall(c, v, view);
    case "funnel":
      return buildFunnel(c, v, view);
    case "timeline":
      return buildTimeline(c, v, view);
    case "facet":
      return buildFacet(c, v, view);
  }
}

const headOf = (v: NormView) => ({ id: v.spec.id, title: v.spec.title, ...(v.spec.note ? { note: v.spec.note } : {}) });
const emphasised = (r: NormView["rows"][number], view: ViewMeta) => view.emphasis.some((e) => matches(r, e.where));

function buildPoint(c: Candidate, v: NormView, view: ViewMeta): PointVisual {
  const x = c.x as string;
  const y = c.y as string;
  const groups = c.color ? distinct(v, c.color).map((z) => z.s) : [];
  const xu = v.byName.get(x)?.unit;
  const yu = v.byName.get(y)?.unit;
  return {
    kind: "point",
    ...headOf(v),
    xLabel: x,
    yLabel: y,
    ...(xu ? { xUnit: xu } : {}),
    ...(yu ? { yUnit: yu } : {}),
    series: groups,
    points: v.rows
      .filter((r) => r.values[x]?.n != null && r.values[y]?.n != null)
      .map((r) => ({
        x: r.values[x]?.n as number,
        y: r.values[y]?.n as number,
        ...(c.label && r.values[c.label] ? { label: r.values[c.label]?.s } : {}),
        series: c.color ? Math.max(0, groups.indexOf(r.values[c.color]?.s ?? "")) : 0,
        emphasis: emphasised(r, view),
      })),
    view: { ...view, x },
  };
}

function stepRows(c: Candidate, v: NormView, view: ViewMeta) {
  const x = c.x as string;
  const y = c.ys[0] as string;
  return distinct(v, x).map((xv) => {
    const r = v.rows.find((row) => row.values[x]?.s === xv.s);
    return { label: clip(xv.s, 40), value: r?.values[y]?.n ?? 0, emphasis: r ? emphasised(r, view) : false };
  });
}

function buildWaterfall(c: Candidate, v: NormView, view: ViewMeta): WaterfallVisual {
  const rows = stepRows(c, v, view);
  const bridge = isBridge(rows.map((r) => r.value));
  const steps: WaterfallVisual["steps"] = [];
  let run = 0;
  rows.forEach((r, i) => {
    const total = bridge && (i === 0 || i === rows.length - 1);
    if (total) {
      steps.push({ ...r, total: true, start: 0, end: r.value });
      run = r.value;
    } else {
      steps.push({ ...r, total: false, start: run, end: run + r.value });
      run += r.value;
    }
  });
  if (!bridge) steps.push({ label: "Total", value: run, total: true, start: 0, end: run, emphasis: false });
  const unit = unitOf(v, c.ys);
  return { kind: "waterfall", ...headOf(v), steps, ...(unit ? { unit } : {}), view };
}

function buildFunnel(c: Candidate, v: NormView, view: ViewMeta): FunnelVisual {
  const rows = stepRows(c, v, view);
  const first = rows[0]?.value || 1;
  const unit = unitOf(v, c.ys);
  return {
    kind: "funnel",
    ...headOf(v),
    stages: rows.map((r, i) => {
      const prev = i > 0 ? (rows[i - 1]?.value ?? 0) : 0;
      return { ...r, share: r.value / first, conversion: i === 0 ? null : prev > 0 ? r.value / prev : 0 };
    }),
    ...(unit ? { unit } : {}),
    view,
  };
}

function buildTimeline(c: Candidate, v: NormView, view: ViewMeta): TimelineVisual {
  const t = c.x as string;
  const rows = v.rows.filter((r) => r.values[t]).sort((a, b) => (a.values[t]?.n ?? 0) - (b.values[t]?.n ?? 0));
  return {
    kind: "timeline",
    ...headOf(v),
    events: rows.map((r) => {
      const end = c.end ? r.values[c.end]?.s : undefined;
      const detail = c.detail ? r.values[c.detail]?.s : undefined;
      return {
        when: r.values[t]?.s ?? "",
        ...(end ? { end } : {}),
        label: clip(r.values[c.label as string]?.s ?? "", 80),
        ...(detail ? { detail: clip(detail, 80) } : {}),
        emphasis: emphasised(r, view),
      };
    }),
    total: rows.length,
    view: { ...view, x: t },
  };
}

function buildFacet(c: Candidate, v: NormView, view: ViewMeta): FacetVisual {
  const x = c.x as string;
  const by = c.facet as string;
  const y = c.ys[0] as string;
  const xs = distinct(v, x);
  const lastOf = (vals: (number | null)[]) => vals.findLast((z) => z !== null) ?? Number.NEGATIVE_INFINITY;
  const panels = distinct(v, by)
    .map((g) => {
      const rows = v.rows.filter((r) => r.values[by]?.s === g.s);
      return {
        name: clip(g.s, 40),
        values: xs.map((xv) => rows.find((r) => r.values[x]?.s === xv.s)?.values[y]?.n ?? null),
        emphasis: rows.some((r) => emphasised(r, view)),
      };
    })
    // largest latest value first, so the panels also read as a ranking
    .sort((a, b) => lastOf(b.values) - lastOf(a.values));
  const unit = unitOf(v, c.ys);
  return {
    kind: "facet",
    ...headOf(v),
    categories: xs.map((z) => z.s),
    panels,
    ...(unit ? { unit } : {}),
    total: panels.length,
    view: { ...view, x, color: by },
  };
}

// ---------- status and scales ----------

/** Words that carry their own status, whatever order the agent gave them in. Ambiguous ones (high, low) don't. */
const STATUS_WORDS: Record<string, Tone> = {
  red: "critical",
  critical: "critical",
  severe: "critical",
  fail: "critical",
  failed: "critical",
  blocked: "critical",
  "no-go": "critical",
  "off track": "critical",
  orange: "serious",
  serious: "serious",
  major: "serious",
  amber: "warning",
  yellow: "warning",
  warning: "warning",
  "at risk": "warning",
  caution: "warning",
  hold: "warning",
  partial: "warning",
  green: "good",
  pass: "good",
  passed: "good",
  ok: "good",
  done: "good",
  complete: "good",
  "on track": "good",
  go: "good",
  grey: "neutral",
  gray: "neutral",
  "n/a": "neutral",
  unknown: "neutral",
  pending: "neutral",
  "not started": "neutral",
  tbd: "neutral",
};

export function statusTone(s: string): Tone | null {
  const k = s
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, " ");
  return STATUS_WORDS[k] ?? STATUS_WORDS[k.replace(/-/g, " ")] ?? null;
}

/** How an ordinal field colours: by its words when every value is a status word, else by position on its scale. */
function ordinalScale(
  f: NormField,
  values: Val[],
): { scale: "status" | "ordinal"; tone: (x: Val) => Tone; level: (x: Val) => number } {
  const words = f.scale ?? values.map((x) => x.s);
  if (words.length && words.every((w) => statusTone(w)))
    return { scale: "status", tone: (x) => statusTone(x.s) ?? "neutral", level: () => 1 };
  const k = Math.max(1, (f.scale?.length ?? values.length) - 1);
  const idx = (x: Val) =>
    x.n ??
    Math.max(
      0,
      values.findIndex((w) => w.s === x.s),
    );
  return { scale: "ordinal", tone: () => "seq", level: (x) => idx(x) / k };
}

const TONE_ORDER: Tone[] = ["critical", "serious", "warning", "good", "neutral"];

function buildHeatmap(c: Candidate, v: NormView, view: ViewMeta): HeatmapVisual {
  const x = c.x as string;
  const y = c.y as string;
  const val = c.color as string;
  const vf = v.byName.get(val) as NormField;
  const cols = distinct(v, x);
  const rows = distinct(v, y);
  const vals = v.rows.map((r) => r.values[val]).filter((z): z is Val => !!z);
  let scale: HeatmapVisual["scale"];
  let cell: (z: Val) => HeatCell;
  let legend: HeatmapVisual["legend"];
  if (vf.type === "quantitative") {
    const ns = vals.map((z) => z.n ?? 0);
    const lo = Math.min(...ns);
    const hi = Math.max(...ns);
    scale = "sequential";
    cell = (z) => ({ label: z.s, value: z.n, tone: "seq", level: hi === lo ? 1 : ((z.n ?? lo) - lo) / (hi - lo) });
    legend = [
      { label: String(lo), tone: "seq", level: 0 },
      { label: String(hi), tone: "seq", level: 1 },
    ];
  } else {
    const o = ordinalScale(vf, distinct(v, val));
    scale = o.scale;
    cell = (z) => ({ label: z.s, value: z.n, tone: o.tone(z), level: o.level(z) });
    const order = vf.scale ? vf.scale.map((s) => ({ n: vf.scale?.indexOf(s) ?? 0, s })) : distinct(v, val);
    legend = order.map((z) => ({ label: z.s, tone: o.tone(z), level: o.level(z) }));
    if (scale === "status") legend.sort((a, b) => TONE_ORDER.indexOf(a.tone) - TONE_ORDER.indexOf(b.tone));
  }
  const cells = rows.map((rv) =>
    cols.map((cv) => {
      const r = v.rows.find((row) => row.values[x]?.s === cv.s && row.values[y]?.s === rv.s);
      const z = r?.values[val];
      return z ? cell(z) : null;
    }),
  );
  return {
    kind: "heatmap",
    id: v.spec.id,
    title: v.spec.title,
    ...(v.spec.note ? { note: v.spec.note } : {}),
    xLabel: x,
    yLabel: y,
    columns: cols.map((z) => z.s),
    rows: rows.map((z) => z.s),
    cells,
    scale,
    legend,
    ...(vf.unit ? { unit: vf.unit } : {}),
    view: { ...view, x, color: val },
  };
}

function buildTable(v: NormView, view: ViewMeta): TableVisual {
  const intent = v.spec.intent;
  const firstQ = v.fields.findIndex((f) => f.type === "quantitative");
  const qName = v.fields[firstQ]?.name;
  const bars =
    firstQ >= 0 &&
    (intent === "compare" || intent === "rank" || intent === "distribution") &&
    v.rows.length > 1 &&
    v.rows.every((r) => (r.values[qName as string]?.n ?? 0) >= 0)
      ? firstQ
      : null;
  const scales = v.fields.map((f) => (f.type === "ordinal" ? ordinalScale(f, distinct(v, f.name)) : null));
  let rows = v.rows.map((r) => ({
    cells: v.fields.map((f) => {
      const z = r.values[f.name];
      return z ? (f.type === "quantitative" ? z.n : z.s) : null;
    }),
    tones: v.fields.map((f, i) => {
      const z = r.values[f.name];
      const s = scales[i];
      return z && s?.scale === "status" ? s.tone(z) : null;
    }),
    emphasis: view.emphasis.some((e) => matches(r, e.where)),
    t: (() => {
      const tf = v.fields.find((f) => f.type === "temporal");
      return tf ? (r.values[tf.name]?.n ?? 0) : 0;
    })(),
  }));
  if (intent === "rank" && qName) rows.sort((a, b) => Number(b.cells[firstQ] ?? 0) - Number(a.cells[firstQ] ?? 0));
  else if (intent === "sequence" || intent === "trend") rows.sort((a, b) => a.t - b.t);
  rows = rows.slice(0, LIMITS.tableKeep);
  return {
    kind: "table",
    id: v.spec.id,
    title: v.spec.title,
    ...(v.spec.note ? { note: v.spec.note } : {}),
    columns: v.fields.map((f) => ({ name: f.name, type: f.type, ...(f.unit ? { unit: f.unit } : {}) })),
    rows: rows.map(({ cells, tones, emphasis }) => ({ cells, tones, emphasis })),
    bars,
    total: v.rows.length,
    view,
  };
}
