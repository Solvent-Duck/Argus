// Size and geometry for visuals. Pure functions of the spec: the DOM renderer draws what these return,
// and a canvas or export renderer could do the same. Colours and fonts are the renderer's business.

import {
  type EntityItem,
  type EntityVisual,
  entityOrder,
  type FindingItem,
  type FindingVisual,
  findingOrder,
  type MessageVisual,
} from "./objects.ts";
import type { Rect } from "./scene.ts";
import {
  type BarVisual,
  type CalloutVisual,
  type DonutVisual,
  type FacetVisual,
  type FunnelVisual,
  type HeatmapVisual,
  type LineVisual,
  type MetricVisual,
  type PointVisual,
  refsOf,
  type TableVisual,
  type TimelineVisual,
  type Visual,
  type WaterfallVisual,
} from "./visual.ts";

const TITLE_LINE_H = 15;
const TITLE_MAX_LINES = 3;
/** the provenance row under every visual: where the numbers came from */
const FOOTER_H = 24;
const LEGEND_H = 22;

/** Heights of the rows inside a metric's body. */
export const METRIC_ROWS = { value: 44, delta: 22, spark: 36 } as const;

/** Widths of the fixed-width kinds; heatmaps and tables size to their columns (`visualWidth`). */
export const VISUAL_WIDTH = {
  metric: 236,
  bar: 360,
  donut: 320,
  callout: 320,
  line: 360,
  entity: 340,
  finding: 360,
  message: 360,
  point: 360,
  waterfall: 360,
  funnel: 340,
  timeline: 360,
  facet: 420,
} as const;

export function visualWidth(v: Visual): number {
  if (v.kind === "heatmap") return heatmapLayout(v).w;
  if (v.kind === "table") return tableLayout(v).w;
  return VISUAL_WIDTH[v.kind];
}

/** Rough characters per line for body text at the callout's width. */
const CALLOUT_CHARS = 40;
const CALLOUT_LINE_H = 18;

/** room left of a vertical bar chart for its value-axis labels */
const VALUE_AXIS_W = 36;
const BAR_ROW = 12;
const BAR_GAP = 10;
const BAR_VERTICAL_PLOT_H = 170;

/** Height of the title row: the headline wraps to up to three lines, sized for a conservative character width. */
export function titleHeight(v: Visual): number {
  // a callout's tone tag takes the room of about ten characters on the first line, a message's status pill fourteen
  const len = v.title.length + (v.kind === "callout" ? 10 : v.kind === "message" ? 14 : 0);
  const perLine = Math.floor((visualWidth(v) - 28) / 7.2);
  return 9 + Math.min(TITLE_MAX_LINES, Math.ceil(len / perLine)) * TITLE_LINE_H + 8;
}

const NOTE_LINE_H = 14;
/** Lines a footnote may take before it ends in an ellipsis; the renderer clamps at the same count. */
export const NOTE_MAX_LINES = 6;

/** Height of the footnote: it wraps to up to six lines, sized for a conservative character width. */
export function noteHeight(v: Visual): number {
  if (!v.note) return 0;
  const perLine = Math.floor((visualWidth(v) - 28) / 6);
  return wrapText(v.note, perLine, NOTE_MAX_LINES).length * NOTE_LINE_H + 6;
}

/**
 * The provenance row. A callout that cites nothing is a conclusion, not data, so it has none; nor does a message,
 * which is the agent's own words.
 */
export function footerHeight(v: Visual): number {
  if (v.kind === "message") return 0;
  return v.kind === "callout" && !refsOf(v).length ? 0 : FOOTER_H;
}

/** Node size for a visual. Fixed per spec so layout stays append-only. */
export function visualSize(v: Visual): { w: number; h: number } {
  const w = visualWidth(v);
  const note = noteHeight(v);
  const footer = footerHeight(v);
  switch (v.kind) {
    case "metric":
      return {
        w,
        h:
          titleHeight(v) +
          METRIC_ROWS.value +
          (v.spark ? METRIC_ROWS.spark : 0) +
          (v.delta ? METRIC_ROWS.delta : 0) +
          note +
          footer,
      };
    case "bar": {
      const legend = v.series.length > 1 ? LEGEND_H : 0;
      const plot =
        v.orientation === "vertical" ? BAR_VERTICAL_PLOT_H + 36 : v.categories.length * barRowHeight(v) + 22 /* axis */;
      return { w, h: titleHeight(v) + legend + plot + note + footer };
    }
    case "donut":
      return { w, h: titleHeight(v) + Math.max(140, 22 * v.slices.length + 8) + note + footer };
    case "callout": {
      return { w, h: titleHeight(v) + calloutLines(v).length * CALLOUT_LINE_H + 12 + note + footer };
    }
    case "line":
      return { w, h: titleHeight(v) + legendHeight(v) + LINE_PLOT_H + note + footer };
    case "heatmap":
      return { w, h: titleHeight(v) + LEGEND_H + heatmapLayout(v).bodyH + note + footer };
    case "table":
      return { w, h: titleHeight(v) + tableLayout(v).bodyH + note + footer };
    case "entity":
      return { w, h: titleHeight(v) + entityLayout(v).bodyH + note + footer };
    case "finding":
      return { w, h: titleHeight(v) + findingLayout(v).bodyH + note + footer };
    case "message":
      return { w, h: titleHeight(v) + messageLayout(v).bodyH + note + footer };
    case "point":
      return { w, h: titleHeight(v) + legendHeight(v) + POINT_PLOT_H + note + footer };
    case "waterfall":
      return { w, h: titleHeight(v) + WATERFALL_PLOT_H + note + footer };
    case "funnel":
      return { w, h: titleHeight(v) + v.stages.length * FUNNEL_ROW + 8 + note + footer };
    case "timeline":
      return { w, h: titleHeight(v) + timelineLayout(v).bodyH + note + footer };
    case "facet":
      return { w, h: titleHeight(v) + facetLayout(v, w).bodyH + note + footer };
  }
}

/** A legend row for charts whose colours name something: several bar or line series, and every heatmap. */
function legendHeight(v: Visual): number {
  if (v.kind === "heatmap") return LEGEND_H;
  if (v.kind === "bar" || v.kind === "line" || v.kind === "point") return v.series.length > 1 ? LEGEND_H : 0;
  return 0;
}

export interface VisualRows {
  title: { y: number; h: number };
  /** bar charts with more than one series */
  legend: { y: number; h: number } | null;
  body: { y: number; h: number };
  note: { y: number; h: number } | null;
  /** the provenance row */
  footer: { y: number; h: number };
}

/** The vertical bands every visual is built from, top to bottom. They always add up to `visualSize(v).h`. */
export function visualRows(v: Visual): VisualRows {
  const { h } = visualSize(v);
  const legend = legendHeight(v) > 0;
  const top = titleHeight(v) + (legend ? LEGEND_H : 0);
  const bottom = h - footerHeight(v) - noteHeight(v);
  return {
    title: { y: 0, h: titleHeight(v) },
    legend: legend ? { y: titleHeight(v), h: LEGEND_H } : null,
    body: { y: top, h: bottom - top },
    note: v.note ? { y: bottom, h: noteHeight(v) } : null,
    footer: { y: h - footerHeight(v), h: footerHeight(v) },
  };
}

function barRowHeight(v: BarVisual): number {
  return (v.stacked ? 1 : v.series.length) * BAR_ROW + BAR_GAP;
}

// ---------- numbers ----------

/** A scale that starts and ends on round numbers and always includes zero. */
export function niceDomain(min: number, max: number, ticks = 4): { min: number; max: number; step: number } {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  if (hi === lo) return { min: 0, max: 1, step: 1 / ticks };
  const raw = (hi - lo) / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
  return { min: Math.floor(lo / step) * step, max: Math.ceil(hi / step) * step, step };
}

const trim = (n: number, digits: number): string => {
  const s = n.toFixed(digits);
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
};

/** Compact display for a number: 1250 -> "1.25k", 3_400_000 -> "3.4M". Unit is a suffix, or a prefix for currency. */
export function formatValue(n: number, unit?: string): string {
  const a = Math.abs(n);
  const body =
    a >= 1e9
      ? `${trim(n / 1e9, 2)}B`
      : a >= 1e6
        ? `${trim(n / 1e6, 2)}M`
        : a >= 1e4
          ? `${trim(n / 1e3, 1)}k`
          : trim(n, a < 10 ? 2 : 1);
  if (!unit) return body;
  if (/^[$€£¥]$/.test(unit)) return n < 0 ? `-${unit}${body.slice(1)}` : `${unit}${body}`;
  return unit === "%" ? `${body}%` : `${body} ${unit}`;
}

// ---------- metric ----------

export type DeltaTone = "good" | "bad" | "neutral";

export function deltaTone(delta: NonNullable<MetricVisual["delta"]>): DeltaTone {
  if (delta.value === 0 || delta.good === "neutral") return "neutral";
  return delta.value > 0 === (delta.good === "up") ? "good" : "bad";
}

/** "+3.2 pp vs 2023" */
export function deltaText(delta: NonNullable<MetricVisual["delta"]>): string {
  const sign = delta.value > 0 ? "+" : delta.value < 0 ? "−" : "";
  const body = formatValue(Math.abs(delta.value), delta.unit);
  return delta.label ? `${sign}${body} ${delta.label}` : `${sign}${body}`;
}

export function metricText(v: MetricVisual): string {
  return typeof v.value === "number" ? formatValue(v.value, v.unit) : v.unit ? `${v.value} ${v.unit}` : v.value;
}

/** SVG polyline path for a sparkline that fills `w` x `h`, plus the final point for an end dot. */
export function sparkPath(values: number[], w: number, h: number): { d: string; last: { x: number; y: number } } {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const pts = values.map((v, i) => ({ x: (i / (values.length - 1)) * w, y: h - ((v - lo) / span) * h }));
  const d = pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  return { d, last: pts[pts.length - 1] ?? { x: 0, y: 0 } };
}

// ---------- bar ----------

export interface BarGeometry {
  orientation: BarVisual["orientation"];
  /** the drawing area, in node coordinates */
  plot: Rect;
  /** where value 0 sits along the value axis */
  zero: number;
  ticks: { value: number; pos: number; label: string }[];
  groups: {
    label: string;
    /** centre of the group along the category axis */
    center: number;
    bars: { series: number; value: number; label: string; rect: Rect }[];
  }[];
}

const clampPos = (n: number) => Math.round(n * 100) / 100;

/** Bars for a bar visual laid out in a `w` x `h` node. Horizontal bars grow right, vertical bars grow up. */
export function barGeometry(v: BarVisual, w: number, h: number): BarGeometry {
  const horizontal = v.orientation === "horizontal";
  const legend = v.series.length > 1 ? LEGEND_H : 0;
  const top = titleHeight(v) + legend;
  const bottom = h - footerHeight(v) - noteHeight(v);
  const longest = Math.max(...v.categories.map((c) => c.length));
  const labelW = horizontal ? Math.min(120, Math.round(longest * 6.2) + 8) : 0;
  const plot: Rect = horizontal
    ? { x: 16 + labelW, y: top, w: w - 32 - labelW - 44, h: bottom - top - 22 }
    : { x: 16 + VALUE_AXIS_W, y: top + 18, w: w - 32 - VALUE_AXIS_W, h: bottom - top - 18 - 28 };

  // value extent: stacked bars sum per category, grouped bars use each value
  const totals = v.categories.map((_, i) => v.series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const flat = v.series.flatMap((s) => s.values);
  const dom = niceDomain(v.stacked ? 0 : Math.min(...flat), v.stacked ? Math.max(...totals) : Math.max(...flat));
  const len = horizontal ? plot.w : plot.h;
  const at = (val: number) => ((val - dom.min) / (dom.max - dom.min)) * len;
  // value axis position: left-to-right, or bottom-to-top (so flip for vertical)
  const pos = (val: number) => clampPos(horizontal ? plot.x + at(val) : plot.y + plot.h - at(val));
  const zero = pos(0);

  const ticks: BarGeometry["ticks"] = [];
  for (let t = dom.min; t <= dom.max + dom.step / 2; t += dom.step) {
    const value = Math.round(t / dom.step) * dom.step;
    ticks.push({ value, pos: pos(value), label: formatValue(value, v.unit) });
  }

  const n = v.categories.length;
  const band = (horizontal ? plot.h : plot.w) / n;
  const per = v.stacked ? 1 : v.series.length;
  const thick = Math.min(BAR_ROW * 1.6, (band * 0.72) / per);

  const groups: BarGeometry["groups"] = v.categories.map((label, ci) => {
    const centre = (horizontal ? plot.y : plot.x) + band * (ci + 0.5);
    const bars: BarGeometry["groups"][number]["bars"] = [];
    let acc = 0;
    v.series.forEach((s, si) => {
      const value = s.values[ci] ?? 0;
      const from = v.stacked ? acc : 0;
      const to = from + value;
      if (v.stacked) acc = to;
      const a = pos(from);
      const b = pos(to);
      const offset = v.stacked ? 0 : (si - (per - 1) / 2) * thick;
      const along = Math.min(a, b);
      const extent = Math.abs(b - a);
      const across = centre + offset - thick / 2;
      bars.push({
        series: si,
        value,
        label: formatValue(value, v.unit),
        rect: horizontal
          ? { x: clampPos(along), y: clampPos(across), w: clampPos(extent), h: clampPos(thick) }
          : { x: clampPos(across), y: clampPos(along), w: clampPos(thick), h: clampPos(extent) },
      });
    });
    return { label, center: clampPos(centre), bars };
  });
  return { orientation: v.orientation, plot, zero, ticks, groups };
}

/** Which end of a bar holds the data (the other end sits on the baseline). */
export type BarEnd = "right" | "left" | "top" | "bottom" | "none";

/** A bar as a closed SVG path with the data end rounded and the baseline end square. */
export function roundedBarPath(r: Rect, end: BarEnd, radius = 4): string {
  const { x, y, w, h } = r;
  const k = Math.min(radius, w / 2, h / 2);
  const f = (n: number) => Number(n.toFixed(2));
  if (end === "none" || k <= 0) return `M${f(x)},${f(y)} H${f(x + w)} V${f(y + h)} H${f(x)} Z`;
  const a = (dx: number, dy: number, sweep: 0 | 1) => `A${f(k)},${f(k)} 0 0 ${sweep} ${f(x + dx)},${f(y + dy)}`;
  switch (end) {
    case "right":
      return `M${f(x)},${f(y)} H${f(x + w - k)} ${a(w, k, 1)} V${f(y + h - k)} ${a(w - k, h, 1)} H${f(x)} Z`;
    case "left":
      return `M${f(x + w)},${f(y)} H${f(x + k)} ${a(0, k, 0)} V${f(y + h - k)} ${a(k, h, 0)} H${f(x + w)} Z`;
    case "top":
      return `M${f(x)},${f(y + h)} V${f(y + k)} ${a(k, 0, 1)} H${f(x + w - k)} ${a(w, k, 1)} V${f(y + h)} Z`;
    case "bottom":
      return `M${f(x)},${f(y)} H${f(x + w)} V${f(y + h - k)} ${a(w - k, h, 1)} H${f(x + k)} ${a(0, h - k, 1)} Z`;
  }
}

/** A share of a whole: "<1%", "4.2%", "38%". */
export function formatPct(p: number): string {
  if (p <= 0) return "0%";
  if (p < 1) return "<1%";
  return p < 10 ? `${p.toFixed(1).replace(/\.0$/, "")}%` : `${Math.round(p)}%`;
}

// ---------- donut ----------

export interface DonutGeometry {
  cx: number;
  cy: number;
  r: number;
  inner: number;
  total: number;
  totalLabel: string;
  arcs: {
    label: string;
    value: number;
    /** share of the total, 0-100 */
    pct: number;
    start: number;
    end: number;
    /** closed SVG path for the ring segment; empty for a zero-value slice */
    d: string;
  }[];
}

const TAU = Math.PI * 2;

/** Ring segments starting at 12 o'clock and running clockwise, in the order the agent gave them. */
export function donutGeometry(
  v: DonutVisual,
  cx: number,
  cy: number,
  r: number,
  inner = r * 0.62,
  /** surface-coloured gap between neighbouring slices, in px along the outer edge */
  gap = 0,
): DonutGeometry {
  const total = v.slices.reduce((s, x) => s + x.value, 0);
  let angle = -Math.PI / 2;
  const arcs = v.slices.map((s) => {
    const sweep = (s.value / total) * TAU;
    const start = angle;
    angle += sweep;
    // trim half the gap off each end, unless the slice is too thin to survive it
    const pad = Math.min(gap / r / 2, sweep / 4);
    return {
      label: s.label,
      value: s.value,
      pct: (s.value / total) * 100,
      start,
      end: start + sweep,
      d: ringPath(cx, cy, r, inner, start + pad, sweep - 2 * pad),
    };
  });
  return { cx, cy, r, inner, total, totalLabel: v.center ?? formatValue(total, v.unit), arcs };
}

function ringPath(cx: number, cy: number, r: number, inner: number, start: number, sweep: number): string {
  if (sweep <= 0) return "";
  const p = (rad: number, a: number) => `${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`;
  // an arc cannot start and end at the same point, so a full ring is two halves
  if (sweep >= TAU - 1e-6) {
    const mid = start + Math.PI;
    return `M${p(r, start)} A${r},${r} 0 1 1 ${p(r, mid)} A${r},${r} 0 1 1 ${p(r, start)} M${p(inner, start)} A${inner},${inner} 0 1 0 ${p(inner, mid)} A${inner},${inner} 0 1 0 ${p(inner, start)} Z`;
  }
  const end = start + sweep;
  const large = sweep > Math.PI ? 1 : 0;
  return `M${p(r, start)} A${r},${r} 0 ${large} 1 ${p(r, end)} L${p(inner, end)} A${inner},${inner} 0 ${large} 0 ${p(inner, start)} Z`;
}

// ---------- callout ----------

/** Body text split into lines for the callout's width, so the renderer and `visualSize` agree. */
export function calloutLines(v: CalloutVisual): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of v.body.split(/\s+/)) {
    if (line && line.length + 1 + word.length > CALLOUT_CHARS) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

// ---------- line ----------

const LINE_PLOT_H = 196;
/** room one x label needs, so neighbours never touch */
const LINE_LABEL_W = 64;

export interface LineGeometry {
  plot: Rect;
  ticks: { value: number; pos: number; label: string }[];
  /** x position of each category */
  xs: number[];
  /** category labels that fit, thinned evenly; always the first and last */
  labels: { i: number; x: number; text: string }[];
  series: { name: string; d: string; area: string; points: { i: number; x: number; y: number; value: number }[] }[];
}

/** A value scale on round numbers. Lines need not start at zero (areas do), so small changes stay visible. */
export function lineDomain(values: number[], zero: boolean): { min: number; max: number; step: number } {
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (zero || lo === hi) return niceDomain(lo, hi);
  const pad = (hi - lo) * 0.08;
  lo -= pad;
  hi += pad;
  const raw = (hi - lo) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
  // stay on the data's side of zero rather than padding across it
  const min = Math.floor(lo / step) * step;
  return { min: Math.min(...values) >= 0 ? Math.max(0, min) : min, max: Math.ceil(hi / step) * step, step };
}

export function lineGeometry(v: LineVisual, w: number, h: number): LineGeometry {
  const top = titleHeight(v) + legendHeight(v);
  const bottom = h - footerHeight(v) - noteHeight(v);
  const plot = { x: 14 + VALUE_AXIS_W, y: top + 10, w: w - 28 - VALUE_AXIS_W, h: bottom - top - 10 - 26 };
  const all = v.series.flatMap((s) => s.values.filter((x): x is number => x !== null));
  const dom = lineDomain(all.length ? all : [0], v.area);
  const span = dom.max - dom.min || 1;
  const y = (n: number) => clampPos(plot.y + plot.h - ((n - dom.min) / span) * plot.h);
  const n = v.categories.length;
  const xs = v.categories.map((_, i) => clampPos(plot.x + (n === 1 ? plot.w / 2 : (i / (n - 1)) * plot.w)));
  const ticks: LineGeometry["ticks"] = [];
  for (let t = dom.min; t <= dom.max + dom.step / 2; t += dom.step)
    ticks.push({ value: t, pos: y(t), label: formatValue(t, v.unit) });
  const room = Math.max(1, Math.floor(plot.w / LINE_LABEL_W));
  const every = Math.max(1, Math.ceil(n / room));
  const picked = v.categories.map((_, i) => i).filter((i) => i % every === 0);
  // always label the last point; drop the label before it if the two would crowd
  const lastPicked = picked.at(-1) ?? 0;
  if (lastPicked !== n - 1) {
    if ((xs[n - 1] ?? 0) - (xs[lastPicked] ?? 0) < LINE_LABEL_W && picked.length > 1) picked.pop();
    picked.push(n - 1);
  }
  const labels = picked.map((i) => ({ i, x: xs[i] ?? 0, text: v.categories[i] ?? "" }));
  const series = v.series.map((s) => {
    const points = s.values
      .map((value, i) => (value === null ? null : { i, x: xs[i] ?? 0, y: y(value), value }))
      .filter((p): p is NonNullable<typeof p> => p !== null);
    // a gap in the data breaks the line
    let d = "";
    let prev = -2;
    for (const p of points) {
      d += `${p.i === prev + 1 ? "L" : "M"}${p.x},${p.y} `;
      prev = p.i;
    }
    const base = y(Math.max(dom.min, 0));
    const area = points.length > 1 ? `${d}L${points.at(-1)?.x},${base} L${points[0]?.x},${base} Z` : "";
    return { name: s.name, d: d.trim(), area, points };
  });
  return { plot, ticks, xs, labels, series };
}

// ---------- heatmap ----------

const HEAT = { pad: 14, labelW: 116, cellH: 24, flatHead: 20 } as const;

export interface HeatmapLayout {
  w: number;
  /** body height: column header plus rows */
  bodyH: number;
  cellW: number;
  cellH: number;
  labelW: number;
  /** column header height; labels are angled when the cells are narrower than them */
  headH: number;
  angled: boolean;
}

export function heatmapLayout(v: Pick<HeatmapVisual, "columns" | "rows">): HeatmapLayout {
  const cols = v.columns.length;
  const cellW = cols <= 5 ? 56 : cols <= 8 ? 40 : cols <= 12 ? 30 : 24;
  const longest = Math.min(16, Math.max(0, ...v.columns.map((c) => c.length)));
  const angled = longest * 6.4 > cellW - 6;
  const headH = angled ? Math.max(HEAT.flatHead, Math.round(longest * 4.6 + 12)) : HEAT.flatHead;
  const w = Math.max(300, HEAT.pad * 2 + HEAT.labelW + cols * cellW);
  return {
    w,
    bodyH: headH + v.rows.length * HEAT.cellH + 10,
    cellW,
    cellH: HEAT.cellH,
    labelW: HEAT.labelW,
    headH,
    angled,
  };
}

// ---------- table ----------

const TABLE = {
  pad: 14,
  rowH: 22,
  lineH: 15,
  headH: 24,
  more: 20,
  show: 12,
  maxW: 640,
  minW: 300,
  barW: 56,
  maxLines: 4,
} as const;
/** conservative width of one character of a table cell, in px */
const TABLE_CHAR_W = 6.4;

export interface TableRow {
  /** top within the body, below the header */
  y: number;
  h: number;
  /** each cell's text wrapped to its column: numbers stay on one line, words wrap to up to four */
  lines: string[][];
}

export interface TableLayout {
  w: number;
  bodyH: number;
  /** height of a one-line row */
  rowH: number;
  lineH: number;
  headH: number;
  cols: { x: number; w: number; align: "left" | "right" }[];
  /** rows drawn, each as tall as its longest cell; the rest are counted under the table */
  rows: TableRow[];
  shown: number;
  more: number;
}

/** A table cell as text: numbers compact with their unit, missing values as a dash. */
export function cellText(v: string | number | null, unit?: string): string {
  if (v === null) return "–";
  return typeof v === "number" ? formatValue(v, unit) : v;
}

export function tableLayout(v: Pick<TableVisual, "columns" | "rows" | "bars" | "total">): TableLayout {
  const shown = Math.min(v.rows.length, TABLE.show);
  const widths = v.columns.map((c, i) => {
    const longest = Math.max(
      c.name.length,
      ...v.rows.slice(0, shown).map((r) => cellText(r.cells[i] ?? null, c.unit).length + (r.tones[i] ? 2 : 0)),
    );
    // the first text column usually names the row, so it gets more room; longer cells wrap
    const cap = i === 0 && c.type === "nominal" ? 42 : 28;
    return Math.min(cap, Math.max(4, longest)) * TABLE_CHAR_W + 16 + (v.bars === i ? TABLE.barW : 0);
  });
  const natural = widths.reduce((a, b) => a + b, 0);
  const room = TABLE.maxW - TABLE.pad * 2;
  const k = natural > room ? room / natural : 1;
  let x = TABLE.pad;
  const cols = widths.map((cw, i) => {
    const col = {
      x: Math.round(x),
      w: Math.round(Math.max(44, cw * k)),
      align: (v.columns[i]?.type === "quantitative" ? "right" : "left") as "left" | "right",
    };
    x += col.w;
    return col;
  });
  const w = Math.max(TABLE.minW, Math.round(x + TABLE.pad));
  let y = TABLE.headH;
  const rows = v.rows.slice(0, shown).map((r) => {
    const lines = v.columns.map((c, i) => {
      const text = cellText(r.cells[i] ?? null, c.unit);
      const val = r.cells[i] ?? null;
      if (typeof val === "number" || val === null) return [text];
      const room = (cols[i]?.w ?? 44) - 16 - (r.tones[i] ? 14 : 0) - (v.bars === i ? TABLE.barW : 0);
      return wrapText(text, Math.max(3, Math.floor(room / TABLE_CHAR_W)), TABLE.maxLines);
    });
    const n = Math.max(1, ...lines.map((l) => l.length));
    const h = n === 1 ? TABLE.rowH : TABLE.rowH + (n - 1) * TABLE.lineH;
    const row = { y, h, lines };
    y += h;
    return row;
  });
  const more = v.total - shown;
  return {
    w,
    bodyH: y + (more > 0 ? TABLE.more : 0) + 6,
    rowH: TABLE.rowH,
    lineH: TABLE.lineH,
    headH: TABLE.headH,
    cols,
    rows,
    shown,
    more,
  };
}

// ---------- text ----------

/**
 * Words wrapped to lines of at most `chars` characters, keeping the text's own line breaks; past `maxLines` the
 * last line ends in an ellipsis. Layout and renderer both call it, so the drawing is exactly as tall as measured.
 */
export function wrapText(text: string, chars: number, maxLines = Number.POSITIVE_INFINITY): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const w = word.length > chars ? `${word.slice(0, chars - 1)}…` : word;
      if (line && line.length + 1 + w.length > chars) {
        lines.push(line);
        line = w;
      } else line = line ? `${line} ${w}` : w;
    }
    lines.push(line);
  }
  while (lines.length > 1 && !lines.at(-1)) lines.pop();
  if (lines.length <= maxLines) return lines;
  const out = lines.slice(0, maxLines);
  const last = out[maxLines - 1] ?? "";
  out[maxLines - 1] = `${last.length >= chars ? last.slice(0, chars - 1).trimEnd() : last}…`;
  return out;
}

// ---------- objects ----------

const OBJ = { pad: 8, line: 15, name: 18, more: 20, show: 8, head: 24 } as const;

/** One drawn row of a list object: the item, its top within the body, its height and its wrapped text. */
export interface ObjectRow<T> {
  item: T;
  y: number;
  h: number;
  lines: string[];
  /** an entity's subtitle and facts, wrapped */
  sub?: string[];
  facts?: string[];
}

export interface ListLayout<T> {
  /** height of the summary strip above the rows (finding counts); 0 when there is none */
  headH: number;
  rows: ObjectRow<T>[];
  /** items not drawn, counted under the list */
  more: number;
  bodyH: number;
}

/** Score badge width; the text column starts after it. */
export const ENTITY_BADGE = 36;
const ENTITY_CHARS = Math.floor((VISUAL_WIDTH.entity - 28 - ENTITY_BADGE - 10) / 6.4);

/** "HQ Austin · Revenue $40M" */
export function entityFacts(x: EntityItem): string {
  return Object.entries(x.attributes ?? {})
    .map(([k, v]) => `${k} ${typeof v === "number" ? formatValue(v) : v}`)
    .join(" · ");
}

/**
 * Entities best fit first, each row as tall as its subtitle, facts and the reason for its score need: the subtitle,
 * the facts and the reason for its score each wrap to up to three lines.
 */
export function entityLayout(v: Pick<EntityVisual, "items">): ListLayout<EntityItem> {
  const order = entityOrder(v.items);
  let y = 4;
  const rows = order.slice(0, OBJ.show).map((item) => {
    const why = item.fit?.why ? wrapText(item.fit.why, ENTITY_CHARS, 3) : [];
    const sub = item.subtitle ? wrapText(item.subtitle, ENTITY_CHARS, 3) : [];
    const factText = entityFacts(item);
    const facts = factText ? wrapText(factText, ENTITY_CHARS, 3) : [];
    const n = sub.length + facts.length + why.length;
    const h = Math.max(ENTITY_BADGE + 8, OBJ.pad + OBJ.name + n * OBJ.line + 6);
    const row = { item, y, h, lines: why, sub, facts };
    y += h;
    return row;
  });
  const more = order.length - rows.length;
  return { headH: 0, rows, more, bodyH: y + (more > 0 ? OBJ.more : 0) + 4 };
}

/** Glyph column width; the statement starts after it. */
export const FINDING_GLYPH = 26;
const FINDING_CHARS = Math.floor((VISUAL_WIDTH.finding - 28 - FINDING_GLYPH) / 6.6);

/** Findings worst first under a strip of counts by severity; each statement wraps to up to six lines. */
export function findingLayout(v: Pick<FindingVisual, "items">): ListLayout<FindingItem> {
  const order = findingOrder(v.items);
  let y = OBJ.head;
  const rows = order.slice(0, OBJ.show).map((item) => {
    const lines = wrapText(item.statement, FINDING_CHARS, 6);
    const h = OBJ.pad + lines.length * 16 + 14 + 8;
    const row = { item, y, h, lines };
    y += h;
    return row;
  });
  const more = order.length - rows.length;
  return { headH: OBJ.head, rows, more, bodyH: y + (more > 0 ? OBJ.more : 0) + 4 };
}

const ASK_CHARS = Math.floor((VISUAL_WIDTH.message - 28 - 16) / 7.4);
const BODY_CHARS = Math.floor((VISUAL_WIDTH.message - 28) / 6.4);
const MSG = { field: 18, askLabel: 16, askLine: 19, deadline: 17, bodyLine: 15, bodyLines: 4, changed: 20 } as const;

export interface MessageLayout {
  /** To, Cc and Subject rows, top to bottom */
  fields: { label: string; value: string; y: number }[];
  ask: { y: number; h: number; lines: string[] };
  /** body preview, folded to a few lines; null when the body is folded away entirely */
  body: { y: number; lines: string[] } | null;
  /** the "changed since the last draft" row, when the draft was revised */
  changed: { y: number } | null;
  bodyH: number;
}

/** "a@x.com, b@y.com +2" within roughly `chars` characters. */
export function recipientText(list: readonly string[], chars: number): string {
  let out = "";
  for (let i = 0; i < list.length; i++) {
    const next = out ? `${out}, ${list[i]}` : (list[i] ?? "");
    if (next.length > chars && out) return `${out} +${list.length - i}`;
    out = next;
  }
  return out;
}

/** The envelope: who it is to, the subject, the ask in bold, then the body folded to a few lines. */
export function messageLayout(v: MessageVisual): MessageLayout {
  let y = 6;
  const fields: MessageLayout["fields"] = [];
  const field = (label: string, value: string) => {
    fields.push({ label, value, y });
    y += MSG.field;
  };
  field("To", recipientText(v.to, 44));
  if (v.cc.length) field("Cc", recipientText(v.cc, 44));
  if (v.subject) field("Subject", v.subject);
  y += 6;
  const lines = wrapText(v.ask, ASK_CHARS, 3);
  const askH = 8 + MSG.askLabel + lines.length * MSG.askLine + (v.deadline ? MSG.deadline : 0) + 6;
  const ask = { y, h: askH, lines };
  y += askH + 8;
  let body: MessageLayout["body"] = null;
  if (v.body) {
    const bl = wrapText(v.body, BODY_CHARS, MSG.bodyLines);
    body = { y, lines: bl };
    y += bl.length * MSG.bodyLine + 6;
  }
  let changed: MessageLayout["changed"] = null;
  if (v.previous && v.body) {
    changed = { y };
    y += MSG.changed;
  }
  return { fields, ask, body, changed, bodyH: y + 4 };
}

// ---------- point ----------

const POINT_PLOT_H = 236;

export interface PointGeometry {
  plot: Rect;
  xTicks: { value: number; pos: number; label: string }[];
  yTicks: { value: number; pos: number; label: string }[];
  points: { cx: number; cy: number; i: number }[];
}

function ticksOf(dom: { min: number; max: number; step: number }, pos: (n: number) => number, unit?: string) {
  const out: { value: number; pos: number; label: string }[] = [];
  for (let t = dom.min; t <= dom.max + dom.step / 2; t += dom.step)
    out.push({ value: t, pos: clampPos(pos(t)), label: formatValue(t, unit) });
  return out;
}

/** Points in a `w` x `h` node: both axes on round numbers, neither forced to start at zero. */
export function pointGeometry(v: PointVisual, w: number, h: number): PointGeometry {
  const top = titleHeight(v) + legendHeight(v);
  const bottom = h - footerHeight(v) - noteHeight(v);
  // the y title runs above the plot and the x title below its tick labels
  const plot = { x: 14 + VALUE_AXIS_W, y: top + 20, w: w - 28 - VALUE_AXIS_W, h: bottom - top - 20 - 38 };
  const xd = lineDomain(
    v.points.map((p) => p.x),
    false,
  );
  const yd = lineDomain(
    v.points.map((p) => p.y),
    false,
  );
  const px = (n: number) => plot.x + ((n - xd.min) / (xd.max - xd.min || 1)) * plot.w;
  const py = (n: number) => plot.y + plot.h - ((n - yd.min) / (yd.max - yd.min || 1)) * plot.h;
  return {
    plot,
    xTicks: ticksOf(xd, px, v.xUnit),
    yTicks: ticksOf(yd, py, v.yUnit),
    points: v.points.map((p, i) => ({ cx: clampPos(px(p.x)), cy: clampPos(py(p.y)), i })),
  };
}

// ---------- waterfall ----------

const WATERFALL_PLOT_H = 236;

export interface WaterfallGeometry {
  plot: Rect;
  ticks: { value: number; pos: number; label: string }[];
  zero: number;
  bars: { rect: Rect; center: number; tone: "total" | "up" | "down"; label: string; valueY: number }[];
  /** the dotted line from each bar's end to the next bar */
  links: { x1: number; x2: number; y: number }[];
}

export function waterfallGeometry(v: WaterfallVisual, w: number, h: number): WaterfallGeometry {
  const top = titleHeight(v);
  const bottom = h - footerHeight(v) - noteHeight(v);
  const plot = { x: 14 + VALUE_AXIS_W, y: top + 16, w: w - 28 - VALUE_AXIS_W, h: bottom - top - 16 - 36 };
  const ends = v.steps.flatMap((s) => [s.start, s.end]);
  const dom = niceDomain(Math.min(0, ...ends), Math.max(0, ...ends));
  const py = (n: number) => clampPos(plot.y + plot.h - ((n - dom.min) / (dom.max - dom.min || 1)) * plot.h);
  const band = plot.w / v.steps.length;
  const bw = Math.min(44, band * 0.64);
  const bars = v.steps.map((s, i) => {
    const center = plot.x + band * (i + 0.5);
    const y1 = py(Math.max(s.start, s.end));
    const y2 = py(Math.min(s.start, s.end));
    const tone: "total" | "up" | "down" = s.total ? "total" : s.value >= 0 ? "up" : "down";
    const sign = s.total ? "" : s.value > 0 ? "+" : s.value < 0 ? "−" : "";
    const body = formatValue(s.total ? s.value : Math.abs(s.value), v.unit);
    return {
      rect: { x: clampPos(center - bw / 2), y: y1, w: clampPos(bw), h: Math.max(1, clampPos(y2 - y1)) },
      center: clampPos(center),
      tone,
      label: `${sign}${body}`,
      // values sit above rising bars and totals, below falling ones
      valueY: tone === "down" ? y2 + 12 : y1 - 5,
    };
  });
  const links = v.steps.slice(0, -1).map((s, i) => ({
    x1: clampPos((bars[i]?.center ?? 0) + bw / 2),
    x2: clampPos((bars[i + 1]?.center ?? 0) - bw / 2),
    y: py(s.end),
  }));
  return { plot, ticks: ticksOf(dom, py, v.unit), zero: py(0), bars, links };
}

// ---------- funnel ----------

export const FUNNEL_ROW = 36;
const FUNNEL_LABEL_W = 116;

export interface FunnelGeometry {
  rows: { y: number; bar: Rect; valueInside: boolean }[];
  area: { x: number; w: number };
}

/** Centred bars, each as wide as its share of the first stage. */
export function funnelGeometry(v: FunnelVisual, w: number, top: number): FunnelGeometry {
  const area = { x: 14 + FUNNEL_LABEL_W + 8, w: w - 28 - FUNNEL_LABEL_W - 8 };
  const rows = v.stages.map((s, i) => {
    const y = top + 4 + i * FUNNEL_ROW;
    const bw = Math.max(3, s.share * area.w);
    return {
      y,
      bar: { x: clampPos(area.x + (area.w - bw) / 2), y: y + 4, w: clampPos(bw), h: FUNNEL_ROW - 10 },
      valueInside: bw >= 64,
    };
  });
  return { rows, area };
}

// ---------- timeline ----------

const TIMELINE = { pad: 4, labelLine: 16, detailLine: 15, gap: 6, more: 20 } as const;
/** room right of the date column and the rule: 360 wide less padding (28), date (88), dot (12) and gaps (12) */
const TIMELINE_TEXT_W = VISUAL_WIDTH.timeline - 28 - 88 - 12 - 12;
const TIMELINE_LABEL_CHARS = Math.floor(TIMELINE_TEXT_W / 6.6);
const TIMELINE_DETAIL_CHARS = Math.floor(TIMELINE_TEXT_W / 6.1);

export interface TimelineRow {
  y: number;
  h: number;
  /** the event (and its end, after an arrow), wrapped to up to three lines */
  label: string[];
  /** its second line, wrapped to up to two lines */
  detail: string[];
}

/** One row per event, each as tall as its wrapped label and detail. */
export function timelineLayout(v: Pick<TimelineVisual, "events" | "total">): {
  bodyH: number;
  rows: TimelineRow[];
  more: number;
} {
  let y = 0;
  const rows = v.events.map((e) => {
    const label = wrapText(e.end ? `${e.label} → ${e.end}` : e.label, TIMELINE_LABEL_CHARS, 3);
    const detail = e.detail ? wrapText(e.detail, TIMELINE_DETAIL_CHARS, 2) : [];
    const h = TIMELINE.pad + label.length * TIMELINE.labelLine + detail.length * TIMELINE.detailLine + TIMELINE.gap;
    const row = { y, h, label, detail };
    y += h;
    return row;
  });
  const more = v.total - v.events.length;
  return { rows, more, bodyH: y + 8 + (more > 0 ? TIMELINE.more : 0) };
}

// ---------- facet ----------

const FACET = { cols: 3, gap: 10, cellH: 84, plotTop: 30, ownPlotTop: 36, plotBottom: 8, scaleRow: 22 } as const;

export interface FacetLayout {
  bodyH: number;
  cols: number;
  cellW: number;
  cellH: number;
  /** the scale every panel is drawn on, when they share one */
  domain: { min: number; max: number; step: number };
  /** each panel's scale: the shared one, or its own when the panels measure things of very different size */
  domains: { min: number; max: number; step: number }[];
  shared: boolean;
  /** where the plot starts in a cell: below the name, and below the panel's range when it has its own scale */
  plotTop: number;
  more: number;
}

/**
 * Panels whose largest values differ by more than this factor get a scale each: on a shared scale the small ones
 * would draw as flat lines along the floor (headcount in the hundreds next to payment volume in billions).
 */
export const FACET_SHARED_RATIO = 4;

export function facetLayout(v: Pick<FacetVisual, "panels" | "total">, w: number): FacetLayout {
  const cols = Math.min(FACET.cols, Math.max(1, v.panels.length));
  const cellW = (w - 28 - (cols - 1) * FACET.gap) / cols;
  const rows = Math.ceil(v.panels.length / cols);
  const nums = (p: FacetVisual["panels"][number]) => p.values.filter((x): x is number => x !== null);
  const all = v.panels.flatMap(nums);
  const peaks = v.panels.map((p) => Math.max(0, ...nums(p).map(Math.abs))).filter((x) => x > 0);
  const shared = peaks.length < 2 || Math.max(...peaks) / Math.min(...peaks) <= FACET_SHARED_RATIO;
  const domain = lineDomain(all.length ? all : [0], false);
  const domains = v.panels.map((p) => {
    if (shared) return domain;
    const own = nums(p);
    return lineDomain(own.length ? own : [0], false);
  });
  const more = v.total - v.panels.length;
  return {
    // the scale line under the panels also says how many are not shown
    bodyH: rows * (FACET.cellH + FACET.gap) + FACET.scaleRow,
    cols,
    cellW,
    cellH: FACET.cellH,
    domain,
    domains,
    shared,
    plotTop: shared ? FACET.plotTop : FACET.ownPlotTop,
    more,
  };
}

/**
 * One panel's line inside its cell, on its scale. The x positions are every panel's dates together, so a date
 * this panel has no value for is stepped over rather than breaking the line.
 */
export function facetPath(
  values: (number | null)[],
  layout: FacetLayout,
  panel = 0,
): { d: string; last: { x: number; y: number; value: number } | null } {
  const { cellW, cellH } = layout;
  const domain = layout.domains[panel] ?? layout.domain;
  const pw = cellW - 16;
  const ph = cellH - layout.plotTop - FACET.plotBottom;
  const n = values.length;
  let d = "";
  let last: { x: number; y: number; value: number } | null = null;
  values.forEach((val, i) => {
    if (val === null) return;
    const x = clampPos(8 + (n === 1 ? pw / 2 : (i / (n - 1)) * pw));
    const y = clampPos(layout.plotTop + ph - ((val - domain.min) / (domain.max - domain.min || 1)) * ph);
    d += `${last ? "L" : "M"}${x},${y} `;
    last = { x, y, value: val };
  });
  return { d: d.trim(), last };
}
