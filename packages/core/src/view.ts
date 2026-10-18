// The view grammar: instead of picking a chart, the agent describes its data (typed fields and rows) and what the
// view should make visible (an intent), and may suggest a mark. `chooseView` (chooser.ts) picks or checks the
// encoding with fixed rules, and the renderer owns every pixel. Pure data, like the other visuals: field names and
// values are text, never markup. This file is the spec and its validation; the rules live in the chooser.

import { z } from "zod";
import { REF_RE, visualId } from "./visual.ts";

export const VIEW_TOOL = "mcp__argus__present_view";

export const INTENTS = [
  "compare",
  "trend",
  "composition",
  "distribution",
  "relationship",
  "flow",
  "status",
  "sequence",
  "rank",
] as const;
export type Intent = (typeof INTENTS)[number];

export const MARKS = [
  "metric",
  "bar",
  "line",
  "area",
  "arc",
  "heatmap",
  "table",
  "point",
  "waterfall",
  "funnel",
  "timeline",
  "facet",
] as const;
export type Mark = (typeof MARKS)[number];

export const FIELD_TYPES = ["nominal", "ordinal", "quantitative", "temporal"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

const MAX_ROWS = 500;
const name = z.string().trim().min(1).max(40);

const field = z.strictObject({
  name: name.describe("Column name, as used in rows and encoding"),
  type: z
    .enum(FIELD_TYPES)
    .describe(
      "nominal: categories; ordinal: ordered categories (give scale); quantitative: numbers; temporal: dates such as 2024, 2024-03, 2024-03-31 or 2024-Q1",
    ),
  unit: z.string().trim().min(1).max(12).optional().describe("For numbers, e.g. '%', '$', '$M', 'mb/d'"),
  scale: z
    .array(z.string().trim().min(1).max(40))
    .min(2)
    .max(12)
    .optional()
    .describe("Ordinal only: every value in order, lowest or worst first, e.g. ['red','amber','green']"),
});

const cell = z.union([z.number(), z.string().max(120), z.null()]);
// a row's source: URLs run long, so `ref` gets more room than the other cells; parseView checks its form
const rowRef = z.union([z.string().max(500), z.null()]).optional();

export const viewSpecSchema = z.strictObject({
  id: visualId.describe("Stable id. Reuse an id to revise a view you already showed"),
  title: z.string().trim().min(1).max(100).describe("Headline: the claim the view supports, or a plain label"),
  note: z.string().trim().min(1).max(240).optional().describe("Optional footnote, such as the period or a caveat"),
  intent: z
    .enum(INTENTS)
    .describe(
      "What the view should make visible: compare values, a trend over time, how a whole divides (composition), a distribution, a relationship between two things, a flow, status across items, a sequence of events, or a ranking",
    ),
  fields: z.array(field).min(1).max(8).describe("The columns of the data, with their types"),
  rows: z
    .array(z.object({ ref: rowRef }).catchall(cell))
    .min(1)
    .max(MAX_ROWS)
    .describe(
      "One object per row, keyed by field name. Add a `ref` key per row: the URL you read it from, or tool:<tool_use id> if you computed it",
    ),
  mark: z
    .enum(MARKS, {
      error: () =>
        `must be one of ${MARKS.join(", ")}; for a shape not listed, leave mark out and say what you wanted in unmet`,
    })
    .optional()
    .describe("Only if you are sure; otherwise the best mark for the data and intent is chosen for you"),
  encoding: z
    .strictObject({
      x: name.optional(),
      y: name.optional(),
      color: name.optional(),
      label: name.optional(),
      facet: name.optional(),
    })
    .optional()
    .describe(
      "Optional field names per channel. Bars and lines: x is the category or time, y the number, color the series. Heatmaps: x and y are the two axes, color the value. Points: x and y are numbers, label names each point. facet splits a line chart into one small chart per value",
    ),
  stack: z.boolean().optional().describe("Stack bar series instead of grouping them"),
  emphasis: z
    .array(
      z.strictObject({
        where: z
          .record(z.string(), z.union([z.string().max(120), z.number()]))
          .describe("Field values that pick the rows to highlight, e.g. {workstream: 'Commercial'}"),
        note: z.string().trim().min(1).max(80).optional(),
      }),
    )
    .max(2)
    .optional()
    .describe("At most two things a reader must not miss"),
  deliverable: visualId.optional().describe("The id you gave begin_task, to place this view in that deliverable"),
  unmet: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("If no mark fits what you wanted to show (a Sankey, a map…), say so here; the nearest fit is drawn"),
});

export type ViewSpec = z.output<typeof viewSpecSchema>;

/** A value as the chooser sees it: `n` orders or measures it (number, time key, scale index), `s` labels it. */
export interface Val {
  n: number | null;
  s: string;
}

export interface NormField {
  name: string;
  type: FieldType;
  unit?: string;
  scale?: string[];
}

export interface NormRow {
  values: Record<string, Val | null>;
  ref?: string;
}

/** A spec that passed validation, with every value typed. */
export interface NormView {
  spec: ViewSpec;
  fields: NormField[];
  byName: Map<string, NormField>;
  rows: NormRow[];
  refs: string[];
}

export type ParseView = { ok: true; view: NormView } | { ok: false; error: string };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A date-ish value as a sortable key and a short label: 2024, 2024-03, 2024-03-31, 2024-Q1, Q1 2024, FY2024. */
export function parseTime(v: string | number): Val | null {
  if (typeof v === "number")
    return Number.isInteger(v) && v >= 1000 && v <= 9999 ? { n: v * 10000, s: String(v) } : null;
  const t = v.trim();
  let m = /^(?:FY|CY)?\s?(\d{4})$/i.exec(t);
  if (m) return { n: Number(m[1]) * 10000, s: t };
  const quarter = (y: number, q: number): Val => ({ n: y * 10000 + (q - 1) * 300 + 100, s: `${y} Q${q}` });
  m = /^(\d{4})-?Q([1-4])$/i.exec(t);
  if (m) return quarter(Number(m[1]), Number(m[2]));
  m = /^Q([1-4])[\s-]?(\d{4})$/i.exec(t);
  if (m) return quarter(Number(m[2]), Number(m[1]));
  m = /^(\d{4})-(\d{2})(?:-(\d{2}))?(?:[T ][\d:.]+Z?)?$/.exec(t);
  if (m) {
    const mo = Number(m[2]);
    const d = m[3] ? Number(m[3]) : 0;
    if (mo < 1 || mo > 12 || d > 31) return null;
    return {
      n: Number(m[1]) * 10000 + mo * 100 + d,
      s: d ? `${MONTHS[mo - 1]} ${d}, ${m[1]}` : `${MONTHS[mo - 1]} ${m[1]}`,
    };
  }
  return null;
}

const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/**
 * Validates a `present_view` input and types every value. On failure `error` is written for the agent to read and
 * fix its call: one line per problem, as `path: message`.
 */
export function parseView(input: unknown): ParseView {
  const r = viewSpecSchema.safeParse(input);
  if (!r.success)
    return { ok: false, error: lines(r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)) };
  const spec = r.data;
  const errs: string[] = [];
  const fields: NormField[] = spec.fields.map((f) => ({
    name: f.name,
    type: f.type,
    ...(f.unit ? { unit: f.unit } : {}),
    ...(f.scale ? { scale: f.scale } : {}),
  }));
  const byName = new Map<string, NormField>();
  fields.forEach((f, i) => {
    if (f.name === "ref") errs.push(`fields.${i}.name: "ref" is reserved for each row's source`);
    else if (byName.has(f.name)) errs.push(`fields.${i}.name: "${f.name}" is used twice`);
    byName.set(f.name, f);
    if (f.scale && f.type !== "ordinal") errs.push(`fields.${i}.scale: only ordinal fields take a scale`);
  });
  for (const [ch, n] of Object.entries(spec.encoding ?? {}))
    if (n && !byName.has(n))
      errs.push(`encoding.${ch}: "${n}" is not one of the fields (${[...byName.keys()].join(", ")})`);
  spec.emphasis?.forEach((e, i) => {
    for (const k of Object.keys(e.where))
      if (!byName.has(k)) errs.push(`emphasis.${i}.where: "${k}" is not one of the fields`);
  });

  const refs = new Set<string>();
  const rows: NormRow[] = spec.rows.map((raw, ri) => {
    const values: Record<string, Val | null> = {};
    let ref: string | undefined;
    for (const [k, v] of Object.entries(raw)) {
      if (k === "ref") {
        if (typeof v === "string" && REF_RE.test(v.trim())) {
          ref = v.trim();
          refs.add(ref);
        } else if (v !== null) errs.push(`rows.${ri}.ref: must be an http(s) URL or tool:<tool_use id>`);
        continue;
      }
      const f = byName.get(k);
      if (!f) {
        errs.push(`rows.${ri}.${k}: not one of the fields (${[...byName.keys()].join(", ")})`);
        continue;
      }
      values[k] = typed(f, v, `rows.${ri}.${k}`, errs);
    }
    for (const f of fields) if (!(f.name in values)) values[f.name] = null;
    return ref ? { values, ref } : { values };
  });
  if (errs.length) return { ok: false, error: lines(errs) };
  return { ok: true, view: { spec, fields, byName, rows, refs: [...refs] } };
}

function typed(f: NormField, v: string | number | null, path: string, errs: string[]): Val | null {
  if (v === null || v === "") return null;
  switch (f.type) {
    case "quantitative":
      if (typeof v !== "number") {
        errs.push(`${path}: "${v}" must be a number (put units in the field's unit, not the value)`);
        return null;
      }
      return { n: v, s: String(v) };
    case "temporal": {
      const t = parseTime(v);
      if (!t) errs.push(`${path}: "${v}" is not a date; use 2024, 2024-03, 2024-03-31 or 2024-Q1`);
      return t;
    }
    case "ordinal": {
      const s = String(v).trim();
      if (!f.scale) return { n: null, s };
      const i = f.scale.findIndex((x) => same(x, s));
      if (i < 0) errs.push(`${path}: "${s}" is not in the field's scale (${f.scale.join(", ")})`);
      return { n: i < 0 ? null : i, s: i < 0 ? s : (f.scale[i] ?? s) };
    }
    default:
      return { n: null, s: String(v).trim() };
  }
}

function lines(all: string[]): string {
  const out = all.slice(0, 6);
  if (all.length > out.length) out.push(`…and ${all.length - out.length} more`);
  return out.join("\n");
}

/** A field's distinct values in their natural order: time, then the ordinal scale, then first appearance. */
export function distinct(v: NormView, field: string): Val[] {
  const f = v.byName.get(field);
  const seen = new Map<string, Val>();
  for (const r of v.rows) {
    const x = r.values[field];
    if (x && !seen.has(x.s)) seen.set(x.s, x);
  }
  const out = [...seen.values()];
  if (f?.type === "temporal" || (f?.type === "ordinal" && f.scale)) out.sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
  return out;
}

/** Whether a row matches an emphasis's `where`. */
export function matches(row: NormRow, where: Record<string, string | number>): boolean {
  return Object.entries(where).every(([k, w]) => {
    const x = row.values[k];
    if (!x) return false;
    return typeof w === "number" ? x.n === w || x.s === String(w) : same(x.s, w.trim());
  });
}
