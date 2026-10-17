// The distiller's side of core: when a turn ends with a substantial answer and no deliverable, the bridge asks a
// model to turn the answer into one (a title, a bottom line, the steps the agent took, up to three views and any
// findings it names) and records the result as an `argus/deliverable` event. This file holds the shape the model
// returns, the prompt, and `distilledOps`, which validates it with the same parsers as the agent's own calls, so
// a distilled deliverable can't draw anything an agent's couldn't. Every surface labels it as distilled.

import { z } from "zod";
import { chooseView } from "./chooser.ts";
import { type BeginTask, beginTaskSchema, type UpdateTask, updateTaskSchema } from "./deliverable.ts";
import { parseObject, SEVERITIES } from "./objects.ts";
import { PRESET_IDS } from "./presets.ts";
import { INTENTS, MARKS } from "./view.ts";
import type { Visual } from "./visual.ts";

/** What the model returns, and what the `argus/deliverable` event carries. */
export const distilledSchema = z.object({
  /** false for short replies, refusals and questions back to the user: nothing worth a deliverable */
  worth: z.boolean(),
  title: z.string().trim().min(1).max(100),
  preset: z.string().optional(),
  bottom_line: z
    .object({
      line: z.string().trim().min(1).max(160),
      verdict: z.enum(["go", "hold", "no-go"]).optional(),
    })
    .optional(),
  steps: z.array(z.string().trim().min(1).max(80)).max(8),
  /** present_view inputs without id: fields, rows, intent, title, mark */
  views: z.array(z.record(z.string(), z.unknown())).max(3),
  findings: z
    .array(
      z.object({
        severity: z.enum(SEVERITIES),
        statement: z.string().trim().min(1).max(240),
        area: z.string().trim().min(1).max(40).optional(),
      }),
    )
    .max(8),
});
export type Distilled = z.output<typeof distilledSchema>;

export const DISTILL_SYSTEM = [
  "You turn an AI agent's finished answer into a deliverable for a dashboard that people glance at.",
  "Use only what the answer and its sources say. Never add a fact, a number or a judgement the answer does not contain.",
  "Set worth to false when the answer is a short reply, a refusal, a question back to the user, or has no conclusion worth a card.",
  "title: what the answer produced, in a few words. bottom_line.line: its conclusion in one line a reader can act on.",
  `bottom_line.verdict (go, hold, no-go): only when the answer itself recommends investing, waiting or passing. Otherwise leave it out. preset: one of ${PRESET_IDS.join(", ")} when one fits the kind of task.`,
  "steps: the 2-6 things the agent did, as short labels in order.",
  `views: up to 3, only for numbers the answer states, each {title, intent, fields, rows}. intent is one of ${INTENTS.join(", ")}. fields: [{name, type}] named as a reader would say them (revenue, year), with type nominal, ordinal (add scale, worst first), quantitative (add a short unit such as $, $M, $B, % or mb/d) or temporal (dates like 2024 or 2024-Q3). rows: one object per row keyed by field name, with ref set to the source URL the number came from when it is in the list. Leave mark out unless sure (${MARKS.join(", ")}).`,
  "findings: risks or issues the answer names, each with severity (critical, high, medium, low, info), statement and area. Leave views and findings empty when the answer has none.",
].join("\n");

export interface DistillInput {
  prompt: string;
  answer: string;
  /** sources the agent read, URL and title */
  sources: { url: string; title: string }[];
  /** key figures it cited */
  figures: { label: string; value: string; ref: string }[];
}

export function distillPrompt(i: DistillInput): string {
  return [
    `The user asked:\n${i.prompt.slice(0, 2000)}`,
    `The agent answered:\n${i.answer.slice(0, 12000)}`,
    i.sources.length ? `Sources it read:\n${i.sources.map((s) => `- ${s.url} (${s.title})`).join("\n")}` : "",
    i.figures.length
      ? `Figures it cited:\n${i.figures.map((f) => `- ${f.label}: ${f.value} (${f.ref})`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const VERDICT_WORDS: Record<"go" | "hold" | "no-go", RegExp> = {
  go: /\b(go|invest|proceed|recommend (buying|investing|proceeding|moving ahead)|move ahead|approve|worth (buying|pursuing))\b/i,
  hold: /\b(hold|wait|pause|defer|not yet|revisit|hold off)\b/i,
  "no-go":
    /\b(no-go|no go|pass on|decline|walk away|avoid|do not (invest|proceed)|don't (invest|proceed)|against investing)\b/i,
};

/** Whether the answer itself says what a verdict says. A distilled verdict the answer doesn't support is dropped. */
export function verdictSupported(answer: string, verdict: "go" | "hold" | "no-go"): boolean {
  return VERDICT_WORDS[verdict].test(answer);
}

const UNIT_WORDS: [RegExp, string][] = [
  [/^(usd|us\$|\$|dollars?)\s*(in\s*)?(millions?|mm|m)$|^millions? of (us )?dollars$|^\$ ?m(illions?)?$/i, "$M"],
  [/^(usd|us\$|\$|dollars?)\s*(in\s*)?(billions?|bn|b)$|^billions? of (us )?dollars$|^\$ ?b(illions?)?$/i, "$B"],
  [/^(usd|us\$|\$|dollars?)\s*(in\s*)?(thousands?|k)$|^thousands? of (us )?dollars$/i, "$k"],
  [/^(usd|us dollars?|dollars?)$/i, "$"],
  [/^(percent|per ?cent|percentage|pct)( points?)?$/i, "%"],
];

/** Units a model spells out ("USD millions") become the short form the grammar takes ("$M"); others over 12 go. */
function shortUnits(fields: unknown): unknown {
  if (!Array.isArray(fields)) return fields;
  return fields.map((f) => {
    if (!f || typeof f !== "object" || typeof (f as { unit?: unknown }).unit !== "string") return f;
    const unit = (f as { unit: string }).unit.trim();
    const short = UNIT_WORDS.find(([re]) => re.test(unit))?.[1] ?? unit;
    const { unit: _, ...rest } = f as { unit: string };
    return short.length <= 12 ? { ...rest, unit: short } : rest;
  });
}

/**
 * What a distilled deliverable does to the canvas: the begin and update it stands for, and the visuals it adds, each
 * validated like the agent's own calls. Invalid views are dropped and counted.
 */
export function distilledOps(
  d: Distilled,
  key: string,
): { begin: BeginTask; update: UpdateTask; visuals: Visual[]; dropped: number } | null {
  const steps = d.steps.length ? d.steps : ["Answer"];
  const begin = beginTaskSchema.safeParse({
    id: key,
    title: d.title,
    outline: steps,
    ...(d.preset && PRESET_IDS.includes(d.preset) ? { preset: d.preset } : {}),
  });
  if (!begin.success) return null;
  const update = updateTaskSchema.safeParse({
    id: key,
    steps: Object.fromEntries(steps.map((s) => [s, "done"])),
    ...(d.bottom_line ? { bottom_line: d.bottom_line } : {}),
  });
  if (!update.success) return null;
  const visuals: Visual[] = [];
  let dropped = 0;
  d.views.forEach((v, i) => {
    const r = chooseView({ ...v, fields: shortUnits(v.fields), id: `${key}-v${i}`, deliverable: key });
    if (r.ok) visuals.push(r.visual);
    else dropped++;
  });
  if (d.findings.length) {
    const r = parseObject("finding", {
      id: `${key}-findings`,
      title: "Findings",
      deliverable: key,
      items: d.findings.map((f, i) => ({ id: `f${i}`, ...f })),
    });
    if (r.ok) visuals.push(r.visual);
    else dropped++;
  }
  return { begin: begin.data, update: update.data, visuals, dropped };
}
