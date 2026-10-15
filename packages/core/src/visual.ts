// Visual primitives the agent can ask the canvas to draw (the `present_<kind>` tools on the argus MCP server).
// Pure data: the agent sends numbers and labels, never markup or code. The same schema validates the tool
// call in the bridge and folds into RunState in the adapter. The model API needs an object at the top of a tool's
// input schema, so each kind is its own tool; `visualInputShapes` gives the bridge the fields minus `kind`.

import { z } from "zod";

/** MCP name prefix of the tools; the adapter matches on it. */
export const VISUAL_TOOL_PREFIX = "mcp__argus__present_";

const text = (max: number) => z.string().trim().min(1).max(max);

/** A source URL, or `tool:<tool_use id>` for a value the agent computed. Same convention as `[[fig:]]`. */
const ref = z
  .string()
  .trim()
  .max(500)
  .regex(/^(https?:\/\/\S+|tool:\S+)$/, "ref must be an http(s) URL or tool:<tool_use id>")
  .optional()
  .describe("Where the numbers came from: an http(s) URL you read, or tool:<tool_use id> for a result you computed");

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

export type Visual = z.output<typeof visualSchema>;
export type VisualKind = Visual["kind"];
export type MetricVisual = Extract<Visual, { kind: "metric" }>;
export type BarVisual = Extract<Visual, { kind: "bar" }>;
export type DonutVisual = Extract<Visual, { kind: "donut" }>;
export type CalloutVisual = Extract<Visual, { kind: "callout" }>;

export const VISUAL_KINDS = visualSchema.options.map((o) => o.shape.kind.value) as VisualKind[];

export type ParseVisual = { ok: true; visual: Visual } | { ok: false; error: string };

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
  "You can put charts and key findings on the canvas with the mcp__argus__present_* tools: present_metric (one headline number), present_bar (compare categories), present_donut (how a whole divides, 3-6 parts), present_callout (a key finding, decision or caveat).",
  "Once the numbers are settled and before you write any of the final answer, decide which visuals the answer needs, if any: which results a reader should see rather than read, and which tool fits each. Most answers built on numbers or comparisons need 1 to 3; a qualitative answer may need none. Skip a visual when a sentence says it as well, and use at most 5. Make those calls first, then write the answer.",
  "Give every number a ref: the URL you read it from, or tool:<tool_use id> if you computed it. The canvas checks each ref against what you actually did.",
  "A rejected call lists what to fix; correct it and call again. The visuals are shown right after your answer's opening paragraph, so the explanation that follows need not walk through every number they show. Do not mention the tools.",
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
  const out: (string | undefined)[] = [v.kind === "bar" || v.kind === "donut" ? undefined : v.ref];
  if (v.kind === "bar") for (const s of v.series) out.push(s.ref);
  if (v.kind === "donut") for (const s of v.slices) out.push(s.ref);
  return [...new Set(out.filter((r): r is string => !!r))];
}
