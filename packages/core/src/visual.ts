// Visual primitives the agent can ask the canvas to draw (the `present_<kind>` tools on the argus MCP server).
// Pure data: the agent sends numbers and labels, never markup or code. The same schema validates the tool
// call in the bridge and folds into RunState in the adapter. The model API needs an object at the top of a tool's
// input schema, so each kind is its own tool; `visualInputShapes` gives the bridge the fields minus `kind`.

import { z } from "zod";
import type { ObjectVisual } from "./objects.ts";

/** MCP name prefix of the tools; the adapter matches on it. */
export const VISUAL_TOOL_PREFIX = "mcp__argus__present_";

const text = (max: number) => z.string().trim().min(1).max(max);

/** A source URL, or `tool:<tool_use id>` for a value the agent computed. Same convention as `[[fig:]]`. */
export const REF_RE = /^(https?:\/\/\S+|tool:\S+)$/;
const ref = z
  .string()
  .trim()
  .max(500)
  .regex(REF_RE, "ref must be an http(s) URL or tool:<tool_use id>")
  .optional()
  .describe("Where the numbers came from: an http(s) URL you read, or tool:<tool_use id> for a result you computed");

export const visualId = z
  .string()
  .regex(/^[\w.:-]{1,64}$/, "id must be 1-64 characters of letters, digits and _ . : -");

const common = {
  id: z
    .string()
    .regex(/^[\w.:-]{1,64}$/, "id must be 1-64 characters of letters, digits and _ . : -")
    .describe("Stable id. Reuse an id to revise a visual you already showed"),
  title: text(100).describe("Headline: the claim the visual supports, or a plain label"),
  note: text(240).optional().describe("Optional footnote, such as the period or a caveat"),
};

const metric = z.strictObject({
  ...common,
  kind: z.literal("metric"),
  value: z.union([z.number(), text(24)]).describe("The headline number, or a short string such as 'n/a'"),
  unit: text(12).optional().describe("Shown beside the value, e.g. '%', '$', 'mb/d'"),
  delta: z
    .strictObject({
      value: z.number().describe("Signed change against the baseline"),
      unit: text(12).optional(),
      label: text(40).optional().describe("The baseline, e.g. 'vs 2024'"),
      good: z.enum(["up", "down", "neutral"]).default("up").describe("Which direction is an improvement"),
    })
    .optional(),
  spark: z.array(z.number()).min(2).max(60).optional().describe("Recent values, oldest first, for a trend line"),
  ref,
});

const bar = z
  .strictObject({
    ...common,
    kind: z.literal("bar"),
    categories: z.array(text(40)).min(1).max(20).describe("One label per bar group"),
    series: z
      .array(
        z.strictObject({
          name: text(40),
          values: z.array(z.number()).describe("One value per category, in the same order"),
          ref,
        }),
      )
      .min(1)
      .max(5)
      .describe("One entry per colour. Use one series for a plain bar chart"),
    stacked: z.boolean().default(false).describe("Stack the series instead of grouping them"),
    orientation: z.enum(["horizontal", "vertical"]).default("horizontal"),
    unit: text(12).optional().describe("Applied to axis and bar labels, e.g. '%' or '$B'"),
  })
  .superRefine((v, ctx) => {
    if (v.categories.length * v.series.length < 2)
      ctx.addIssue({
        code: "custom",
        path: ["categories"],
        message: "a bar chart needs at least two bars; for one number use present_metric",
      });
    v.series.forEach((s, i) => {
      if (s.values.length !== v.categories.length)
        ctx.addIssue({
          code: "custom",
          path: ["series", i, "values"],
          message: `has ${s.values.length} values but there are ${v.categories.length} categories`,
        });
      else if (v.stacked && s.values.some((x) => x < 0))
        ctx.addIssue({
          code: "custom",
          path: ["series", i, "values"],
          message: "stacked bars cannot have negative values",
        });
    });
  });

const donut = z
  .strictObject({
    ...common,
    kind: z.literal("donut"),
    slices: z
      .array(z.strictObject({ label: text(40), value: z.number().nonnegative(), ref }))
      .min(3, "a donut needs at least 3 slices; for two values use present_bar, for one use present_metric")
      .max(6, "a donut takes at most 6 slices; fold the smallest into an 'Other' slice or use present_bar")
      .describe("3-6 parts of one whole; shares are computed for you"),
    unit: text(12).optional(),
    center: text(24).optional().describe("Text in the hole. Defaults to the total"),
  })
  .superRefine((v, ctx) => {
    if (!v.slices.some((s) => s.value > 0))
      ctx.addIssue({ code: "custom", path: ["slices"], message: "at least one slice must be greater than zero" });
  });

const callout = z.strictObject({
  ...common,
  kind: z.literal("callout"),
  tone: z.enum(["finding", "decision", "caveat"]).describe("What kind of statement this is"),
  body: text(600).describe("One to three sentences"),
  ref,
});

export const visualSchema = z.discriminatedUnion("kind", [metric, bar, donut, callout]);

/** A visual as a `present_<kind>` tool takes it. */
export type PresentVisual = z.output<typeof visualSchema>;
/** The kinds that have their own `present_<kind>` tool. */
export type VisualKind = PresentVisual["kind"];
export type MetricVisual = Extract<PresentVisual, { kind: "metric" }>;
export type BarVisual = Extract<PresentVisual, { kind: "bar" }>;
export type DonutVisual = Extract<PresentVisual, { kind: "donut" }>;
export type CalloutVisual = Extract<PresentVisual, { kind: "callout" }>;

/**
 * What a visual drawn from `present_view` keeps of the agent's spec: the free tier (intent, emphasis, the
 * deliverable it belongs to) and what the chooser decided about it (warnings), so renderers and the Inspector
 * can show it.
 */
export interface ViewMeta {
  intent: string;
  /** the mark the agent asked for, if any */
  requested?: string;
  /** field names on each channel */
  x?: string;
  color?: string;
  /** what the agent wants a reader not to miss; `where` matches field values */
  emphasis: { where: Record<string, string | number>; note?: string }[];
  /** what the chooser changed or wants the agent to know */
  warnings: string[];
  /** what the agent wanted that the grammar can't draw yet */
  unmet?: string;
  /** the deliverable (by the agent's id) the view belongs to */
  deliverable?: string;
  /** every row's ref, deduplicated */
  refs: string[];
}

/** One status or intensity a cell or value can have. `level` (0..1) places it on a sequential ramp. */
export type Tone = "good" | "warning" | "serious" | "critical" | "neutral" | "seq";

/** Series over an ordered x (time or an ordinal scale). */
export interface LineVisual {
  kind: "line";
  id: string;
  title: string;
  note?: string;
  /** x labels in order */
  categories: string[];
  series: { name: string; values: (number | null)[] }[];
  unit?: string;
  area: boolean;
  view: ViewMeta;
}

export interface HeatCell {
  /** what the cell says: the value formatted, or the ordinal label */
  label: string;
  value: number | null;
  tone: Tone;
  /** 0..1, position on the scale */
  level: number;
}

/** Two discrete axes and a value per cell: status matrices (RAG), scorecards, intensity grids. */
export interface HeatmapVisual {
  kind: "heatmap";
  id: string;
  title: string;
  note?: string;
  xLabel: string;
  yLabel: string;
  columns: string[];
  rows: string[];
  /** rows × columns; null where there is no value */
  cells: (HeatCell | null)[][];
  /** "status" for words like red/amber/green, "ordinal" for another ordered scale, "sequential" for numbers */
  scale: "status" | "ordinal" | "sequential";
  legend: { label: string; tone: Tone; level: number }[];
  unit?: string;
  view: ViewMeta;
}

export interface TableColumn {
  name: string;
  type: "nominal" | "ordinal" | "quantitative" | "temporal";
  unit?: string;
}

/** Rows and columns, with in-cell bars on one numeric column and status dots on ordinal ones. */
export interface TableVisual {
  kind: "table";
  id: string;
  title: string;
  note?: string;
  columns: TableColumn[];
  rows: { cells: (string | number | null)[]; tones: (Tone | null)[]; emphasis: boolean }[];
  /** index of the numeric column drawn with in-cell bars, if any */
  bars: number | null;
  /** rows in the data; `rows` may hold fewer */
  total: number;
  view: ViewMeta;
}

/** Two numbers per row, one point each: how one quantity relates to another. */
export interface PointVisual {
  kind: "point";
  id: string;
  title: string;
  note?: string;
  xLabel: string;
  yLabel: string;
  xUnit?: string;
  yUnit?: string;
  /** colour groups, at most three; empty for one group */
  series: string[];
  points: { x: number; y: number; label?: string; series: number; emphasis: boolean }[];
  view: ViewMeta;
}

/** A bridge from one total to another through signed steps, or signed contributions to a total. */
export interface WaterfallVisual {
  kind: "waterfall";
  id: string;
  title: string;
  note?: string;
  steps: { label: string; value: number; total: boolean; start: number; end: number; emphasis: boolean }[];
  unit?: string;
  view: ViewMeta;
}

/** Ordered stages that only narrow: how many make it from each stage to the next. */
export interface FunnelVisual {
  kind: "funnel";
  id: string;
  title: string;
  note?: string;
  /** `share` of the first stage and `conversion` from the one before, both 0..1 */
  stages: { label: string; value: number; share: number; conversion: number | null; emphasis: boolean }[];
  unit?: string;
  view: ViewMeta;
}

/** Dated events in order, with an optional end date and a second line each. */
export interface TimelineVisual {
  kind: "timeline";
  id: string;
  title: string;
  note?: string;
  events: { when: string; end?: string; label: string; detail?: string; emphasis: boolean }[];
  /** events in the data; `events` may hold fewer */
  total: number;
  view: ViewMeta;
}

/** Small multiples: one small line per group on a shared scale, for more series than one chart can hold. */
export interface FacetVisual {
  kind: "facet";
  id: string;
  title: string;
  note?: string;
  categories: string[];
  panels: { name: string; values: (number | null)[]; emphasis: boolean }[];
  unit?: string;
  /** panels in the data; `panels` may hold fewer */
  total: number;
  view: ViewMeta;
}

export type GrammarVisual =
  | LineVisual
  | HeatmapVisual
  | TableVisual
  | PointVisual
  | WaterfallVisual
  | FunnelVisual
  | TimelineVisual
  | FacetVisual;

/**
 * Anything the canvas can draw: a `present_<kind>` visual (maybe resolved from a view), a grammar-only mark, or an
 * object (objects.ts) with its fixed look.
 */
export type Visual = (PresentVisual & { view?: ViewMeta }) | GrammarVisual | ObjectVisual;
export type DrawKind = Visual["kind"];

export const VISUAL_KINDS = visualSchema.options.map((o) => o.shape.kind.value) as VisualKind[];

export type ParseVisual = { ok: true; visual: PresentVisual } | { ok: false; error: string };

/**
 * Validates a tool input. On failure `error` is written for the agent to read and fix its call:
 * one line per problem, as `path: message`.
 */
export function parseVisual(input: unknown): ParseVisual {
  const kind = input && typeof input === "object" ? (input as { kind?: unknown }).kind : undefined;
  if (!VISUAL_KINDS.includes(kind as VisualKind))
    return { ok: false, error: `kind: must be one of ${VISUAL_KINDS.join(", ")}` };
  const r = visualSchema.safeParse(input);
  if (r.success) return { ok: true, visual: r.data };
  const lines = r.error.issues.slice(0, 6).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
  if (r.error.issues.length > lines.length) lines.push(`…and ${r.error.issues.length - lines.length} more`);
  return { ok: false, error: lines.join("\n") };
}

/** The system-prompt addendum that tells the agent the visual tools exist and when to reach for them. */
export const VISUAL_INSTRUCTIONS = [
  "Put results on the canvas with mcp__argus__present_view (data: typed fields, rows and an intent; the chart is chosen for you) and mcp__argus__present_callout (a key finding, decision or caveat).",
  "Describe the data, not the chart; suggest a mark only when sure. Use emphasis for at most two things a reader must not miss, and unmet when no chart fits what you wanted.",
  "Present results as they settle, not only at the end. Skip a view when a sentence says it as well; most answers need 1 to 3, at most 6.",
  "Give every row a ref: the URL you read it from, or tool:<tool_use id> if you computed it. The canvas checks each ref against what you did.",
  "A rejected call lists what to fix; fix it and call again. Reuse an id to revise. Views show after your answer's opening paragraph, so the text need not walk through their numbers. Do not mention the tools.",
].join(" ");

/** The fields of each kind without `kind` itself: the input schema of its `present_<kind>` tool. */
export const visualInputShapes = Object.fromEntries(
  visualSchema.options.map((o) => {
    const { kind, ...fields } = o.shape;
    return [kind.value, fields];
  }),
) as {
  [O in (typeof visualSchema.options)[number] as O["shape"]["kind"]["value"]]: Omit<O["shape"], "kind">;
};

export const visualToolName = (kind: VisualKind): string => `${VISUAL_TOOL_PREFIX}${kind}`;

/** The kind a tool name draws, or null if it is not one of ours. */
export function visualKindOfTool(name: string): VisualKind | null {
  if (!name.startsWith(VISUAL_TOOL_PREFIX)) return null;
  const kind = name.slice(VISUAL_TOOL_PREFIX.length);
  return VISUAL_KINDS.includes(kind as VisualKind) ? (kind as VisualKind) : null;
}

/** Every source reference in a visual, deduplicated. Drives provenance badges and edges. */
export function refsOf(v: Visual): string[] {
  const out: (string | undefined)[] = [...(v.view?.refs ?? [])];
  if (v.kind === "metric" || v.kind === "callout") out.push(v.ref);
  if (v.kind === "bar") for (const s of v.series) out.push(s.ref);
  if (v.kind === "donut") for (const s of v.slices) out.push(s.ref);
  if (v.kind === "entity") for (const x of v.items) out.push(...(x.refs ?? []));
  if (v.kind === "finding") for (const x of v.items) out.push(...(x.evidence ?? []));
  return [...new Set(out.filter((r): r is string => !!r))];
}
