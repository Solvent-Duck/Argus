// Presets: starting points for common kinds of task, as data. Six are built in; a team can add its own, or override
// a built-in by id, in ~/.argus/presets.json and ./argus.presets.json (written by /setup, checked by `parsePresets`). A preset suggests an outline, what the bottom line
// should say, and the views and objects that usually carry that kind of work, each view with a small example the
// chooser resolves to the mark it names (the tests hold every preset to that). A preset never constrains the
// agent: it can extend, change or skip any of it, and a task with no preset works fully. The suggestions reach
// the agent in begin_task's result, so they cost prompt tokens only when a task uses them.

import { z } from "zod";
import { chooseView } from "./chooser.ts";
import { MARKS } from "./view.ts";
import { visualId } from "./visual.ts";

const PANEL_TOOLS = [
  "present_view",
  "present_entities",
  "present_findings",
  "present_message",
  "present_callout",
] as const;

const text = (max: number) => z.string().trim().min(1).max(max);

export const presetPanelSchema = z.strictObject({
  name: text(40),
  /** the one to make the deliverable's lead view */
  lead: z.boolean().optional(),
  tool: z.enum(PANEL_TOOLS),
  /** when it earns its place */
  why: text(160),
  /** present_view only: a minimal view the chooser resolves to `mark` */
  example: z.record(z.string(), z.unknown()).optional(),
  mark: z.enum(MARKS).optional(),
  /** objects: what goes in */
  fill: text(160).optional(),
});
export type PresetPanel = z.output<typeof presetPanelSchema>;

export const presetSchema = z.strictObject({
  id: visualId,
  title: text(40),
  /** when to pick it, in a line */
  use: text(160),
  outline: z.array(text(80)).min(2).max(12),
  /** what the bottom line should say */
  bottomLine: text(200),
  /** whether the task ends in a decision (a go / hold / no-go verdict) */
  verdict: z.boolean(),
  panels: z.array(presetPanelSchema).min(1).max(6),
  tips: z.array(text(200)).max(4),
});
export type Preset = z.output<typeof presetSchema>;

const ref = "https://example.com/source";
const rows = (list: Record<string, unknown>[]) => list.map((r) => ({ ...r, ref }));

export const PRESETS: Preset[] = [
  {
    id: "research",
    title: "Research",
    use: "A question to answer from sources: a market, a policy, a trend.",
    outline: ["Frame the question", "Gather sources", "Weigh the evidence", "Conclude"],
    bottomLine: "The answer in one line, with its key number; add a verdict only if the question asks for a decision.",
    verdict: false,
    panels: [
      {
        name: "Trend",
        lead: true,
        tool: "present_view",
        why: "When the answer is about change over time.",
        mark: "line",
        example: {
          intent: "trend",
          fields: [
            { name: "year", type: "temporal" },
            { name: "value", type: "quantitative", unit: "%" },
          ],
          rows: rows([2022, 2023, 2024, 2025, 2026].map((year, i) => ({ year, value: 20 + i * 5 }))),
        },
      },
      {
        name: "Comparison",
        tool: "present_view",
        why: "When the answer compares a few options, places or players.",
        mark: "bar",
        example: {
          intent: "compare",
          fields: [
            { name: "option", type: "nominal" },
            { name: "value", type: "quantitative" },
          ],
          rows: rows(["A", "B", "C", "D"].map((option, i) => ({ option, value: 10 + i * 3 }))),
        },
      },
      {
        name: "Key finding",
        tool: "present_callout",
        why: "The one conclusion a reader must not miss.",
        fill: "tone finding, decision or caveat; one to three sentences.",
      },
    ],
    tips: [
      "Declare the claims you weigh sources against with declare_claim.",
      "Cite each number the answer rests on with cite_figure.",
    ],
  },
  {
    id: "financials",
    title: "Financials",
    use: "Reading or modelling a company's numbers: a quarter, a year, a forecast.",
    outline: ["Revenue", "Margins", "Cash", "Segments", "Variances"],
    bottomLine: "The headline numbers and their direction, e.g. 'Revenue up 12% to $48M; margin steady at 14%'.",
    verdict: false,
    panels: [
      {
        name: "Bridge",
        lead: true,
        tool: "present_view",
        why: "When a number moved between two periods: start, the drivers, end.",
        mark: "waterfall",
        example: {
          intent: "flow",
          fields: [
            { name: "step", type: "nominal" },
            { name: "ebitda", type: "quantitative", unit: "$M" },
          ],
          rows: rows([
            { step: "FY25", ebitda: 100 },
            { step: "Price", ebitda: 12 },
            { step: "Volume", ebitda: -5 },
            { step: "FY26", ebitda: 107 },
          ]),
        },
      },
      {
        name: "Revenue trend",
        tool: "present_view",
        why: "Quarters or years of one line item.",
        mark: "line",
        example: {
          intent: "trend",
          fields: [
            { name: "quarter", type: "temporal" },
            { name: "revenue", type: "quantitative", unit: "$M" },
          ],
          rows: rows(
            ["2025-Q3", "2025-Q4", "2026-Q1", "2026-Q2", "2026-Q3"].map((quarter, i) => ({
              quarter,
              revenue: 43 + i * 1.3,
            })),
          ),
        },
      },
      {
        name: "Statement lines",
        tool: "present_view",
        why: "Several line items across periods, with the change.",
        mark: "table",
        example: {
          intent: "compare",
          fields: [
            { name: "line item", type: "nominal" },
            { name: "FY25", type: "quantitative", unit: "$M" },
            { name: "FY26", type: "quantitative", unit: "$M" },
            { name: "change", type: "quantitative", unit: "%" },
          ],
          rows: rows([
            { "line item": "Revenue", FY25: 172, FY26: 193, change: 12 },
            { "line item": "Gross profit", FY25: 69, FY26: 76, change: 10 },
            { "line item": "EBITDA", FY25: 24, FY26: 27, change: 13 },
          ]),
        },
      },
      {
        name: "Headline number",
        tool: "present_view",
        why: "One figure the answer rests on.",
        mark: "metric",
        example: {
          intent: "compare",
          fields: [{ name: "revenue", type: "quantitative", unit: "$M" }],
          rows: rows([{ revenue: 48.2 }]),
        },
      },
    ],
    tips: ["Give every number a ref to the filing or the computation it came from."],
  },
  {
    id: "diligence",
    title: "Diligence",
    use: "Deciding whether to invest in or buy a company.",
    outline: ["Financial", "Commercial", "Regulatory", "Legal", "Team", "Data-room requests"],
    bottomLine: "The verdict and its main reason, e.g. 'Hold: growth is real, but a Medicaid shift squeezes margin'.",
    verdict: true,
    panels: [
      {
        name: "Status matrix",
        lead: true,
        tool: "present_view",
        why: "Red, amber or green per workstream and dimension; fill it in as workstreams finish.",
        mark: "heatmap",
        example: {
          intent: "status",
          fields: [
            { name: "workstream", type: "nominal" },
            { name: "dimension", type: "nominal" },
            { name: "rating", type: "ordinal", scale: ["red", "amber", "green"] },
          ],
          rows: rows(
            ["Financial", "Commercial", "Regulatory"].flatMap((workstream, i) =>
              ["Growth", "Margin"].map((dimension, j) => ({
                workstream,
                dimension,
                rating: ["green", "amber", "red"][(i + j) % 3],
              })),
            ),
          ),
        },
      },
      {
        name: "Findings",
        tool: "present_findings",
        why: "Every risk or red flag, as you find it.",
        fill: "one item per issue: severity (critical to info), area (the workstream), the statement and its evidence.",
      },
      {
        name: "Process timeline",
        tool: "present_view",
        why: "When dates matter: management meetings, LOI, signing, close.",
        mark: "timeline",
        example: {
          intent: "sequence",
          fields: [
            { name: "date", type: "temporal" },
            { name: "milestone", type: "nominal" },
          ],
          rows: rows([
            { date: "2026-06-01", milestone: "LOI" },
            { date: "2026-08-15", milestone: "Signing" },
            { date: "2026-09-30", milestone: "Close" },
          ]),
        },
      },
    ],
    tips: [
      "Set the verdict in update_task's bottom_line as soon as you lean one way, and revise it as you go.",
      "Mark a step blocked, with a note, when you are waiting on documents.",
    ],
  },
  {
    id: "sourcing",
    title: "Sourcing",
    use: "Finding and scoring targets against criteria: companies, practices, people.",
    outline: ["Criteria", "Long list", "Screen", "Score", "Shortlist"],
    bottomLine: "How many qualify and who leads, e.g. '11 of 142 fit; Harbor Behavioral leads'.",
    verdict: false,
    panels: [
      {
        name: "Shortlist",
        lead: true,
        tool: "present_entities",
        why: "The candidates that fit, best first; add them as you score them.",
        fill: "one item per candidate: name, a subtitle (sector, size, place), up to 4 attributes, and a fit score with its reason.",
      },
      {
        name: "Funnel",
        tool: "present_view",
        why: "How many made it through each stage of the search.",
        mark: "funnel",
        example: {
          intent: "flow",
          fields: [
            { name: "stage", type: "ordinal", scale: ["Long list", "Screened", "Shortlist"] },
            { name: "companies", type: "quantitative" },
          ],
          rows: rows([
            { stage: "Long list", companies: 142 },
            { stage: "Screened", companies: 31 },
            { stage: "Shortlist", companies: 6 },
          ]),
        },
      },
      {
        name: "Fit against size",
        tool: "present_view",
        why: "When two numbers decide fit, such as revenue and growth.",
        mark: "point",
        example: {
          intent: "relationship",
          fields: [
            { name: "company", type: "nominal" },
            { name: "revenue", type: "quantitative", unit: "$M" },
            { name: "growth", type: "quantitative", unit: "%" },
          ],
          rows: rows([
            { company: "A", revenue: 12, growth: 30 },
            { company: "B", revenue: 25, growth: 18 },
            { company: "C", revenue: 38, growth: 9 },
          ]),
        },
      },
    ],
    tips: ["Say the criteria in the first step's note, so the Board shows what you are screening for."],
  },
  {
    id: "memo",
    title: "Memo",
    use: "Writing up a recommendation: an investment memo, an IC paper, a brief.",
    outline: ["Thesis", "Market", "Company", "Financials", "Risks", "Recommendation"],
    bottomLine: "The recommendation and the thesis in a line.",
    verdict: true,
    panels: [
      {
        name: "Thesis",
        lead: true,
        tool: "present_callout",
        why: "The argument in one to three sentences.",
        fill: "tone decision; the thesis a reader should remember.",
      },
      {
        name: "Against peers",
        tool: "present_view",
        why: "How the company compares on the metric the thesis rests on.",
        mark: "bar",
        example: {
          intent: "compare",
          fields: [
            { name: "company", type: "nominal" },
            { name: "margin", type: "quantitative", unit: "%" },
          ],
          rows: rows([
            { company: "Target", margin: 18 },
            { company: "Peer A", margin: 12 },
            { company: "Peer B", margin: 14 },
          ]),
        },
      },
      {
        name: "Risks",
        tool: "present_findings",
        why: "What could break the thesis, worst first.",
        fill: "one item per risk: severity, area and the statement.",
      },
    ],
    tips: ["Write each outline section's lead sentence into its step note as you finish it."],
  },
  {
    id: "email",
    title: "Email",
    use: "Drafting a message for someone to send: outreach, a request, an update.",
    outline: ["Gather the asks", "Draft", "Review tone"],
    bottomLine: "Who it is to and what it asks, e.g. 'Draft ready: asks Acme's CFO for payer-level margins by Friday'.",
    verdict: false,
    panels: [
      {
        name: "The message",
        lead: true,
        tool: "present_message",
        why: "The draft itself; revise it by id as it changes.",
        fill: "to, subject, the one ask, a deadline if there is one, the tone, status needs-approval when it is ready, and the body.",
      },
      {
        name: "Open questions",
        tool: "present_callout",
        why: "Anything the user must decide before it goes out.",
        fill: "tone caveat; the open question in a sentence.",
      },
    ],
    tips: ["Never send it yourself unless the user asked you to; mark it needs-approval instead."],
  },
];

export const PRESET_IDS = PRESETS.map((p) => p.id);
export const presetById = (id: string): Preset | undefined => PRESETS.find((p) => p.id === id);

/** "workstream (nominal), rating (ordinal: red, amber, green), revenue (quantitative, $M)" */
function fieldsText(example: Record<string, unknown>): string {
  const fields = (example.fields ?? []) as { name: string; type: string; unit?: string; scale?: string[] }[];
  return fields
    .map((f) => {
      const extra = f.scale ? `: ${f.scale.join(", ")}` : f.unit ? `, ${f.unit}` : "";
      return `${f.name} (${f.type}${extra})`;
    })
    .join(", ");
}

/** What begin_task tells the agent when it names a preset. */
export function presetGuide(p: Preset): string {
  const panels = p.panels.map((x) => {
    const head = `- ${x.name}${x.lead ? " (lead)" : ""}: ${x.tool}`;
    const how =
      x.tool === "present_view" && x.example
        ? `, intent ${String(x.example.intent)}, fields like ${fieldsText(x.example)}; draws as ${x.mark}.`
        : x.fill
          ? `: ${x.fill}`
          : ".";
    return `${head}${how} ${x.why}`;
  });
  return [
    `Preset: ${p.title}. ${p.use}`,
    `Bottom line: ${p.bottomLine}${p.verdict ? " Give a verdict (go, hold or no-go)." : ""}`,
    "Views and objects that usually carry this kind of work (use the ones your findings support, skip the rest, add your own):",
    ...panels,
    ...p.tips.map((t) => `Tip: ${t}`),
  ].join("\n");
}

/** Named in a lowercase form for the tool's description and the prompt: "research, financials, …". */
export const PRESET_LIST = PRESET_IDS.join(", ");

/** A team's presets win over the built-ins with the same id; any others are added. */
export function findPreset(id: string, team: readonly Preset[] = []): Preset | undefined {
  return team.find((p) => p.id === id) ?? presetById(id);
}

/** Every preset an agent can name: the built-ins (or the team's versions of them), then the team's own. */
export function allPresets(team: readonly Preset[] = []): Preset[] {
  return mergePresets(PRESETS, team);
}

/** Merges preset lists in order, later ones winning per id; each keeps the position of its first appearance. */
export function mergePresets(...lists: readonly (readonly Preset[])[]): Preset[] {
  const out = new Map<string, Preset>();
  for (const list of lists) for (const p of list) out.set(p.id, p);
  return [...out.values()];
}

export const presetsSchema = z.array(presetSchema).max(40);

/**
 * Validates a team's presets, with errors written for the agent to fix: the schema, one lead per preset, and every
 * suggested view's example must draw as the mark it names, as the built-ins are held to in the tests.
 */
export function parsePresets(raw: unknown): { ok: true; presets: Preset[] } | { ok: false; error: string } {
  const r = presetsSchema.safeParse(raw);
  if (!r.success) {
    const lines = r.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "presets"}: ${i.message}`);
    if (r.error.issues.length > lines.length) lines.push(`…and ${r.error.issues.length - lines.length} more`);
    return { ok: false, error: lines.join("\n") };
  }
  const errs: string[] = [];
  const ids = new Set<string>();
  r.data.forEach((p, i) => {
    if (ids.has(p.id)) errs.push(`${i}.id: "${p.id}" is used twice`);
    ids.add(p.id);
    const leads = p.panels.filter((x) => x.lead).length;
    if (leads !== 1) errs.push(`${i}.panels: mark exactly one panel as lead (found ${leads})`);
    p.panels.forEach((x, j) => {
      const at = `${i}.panels.${j}`;
      if (x.tool !== "present_view") {
        if (!x.fill) errs.push(`${at}.fill: say what goes in this ${x.tool.replace("present_", "")}`);
        return;
      }
      if (!x.example || !x.mark) {
        errs.push(`${at}: a present_view panel needs an example and the mark it draws as`);
        return;
      }
      const v = chooseView({ id: "example", title: x.name, ...x.example });
      if (!v.ok) errs.push(`${at}.example: ${v.error.split("\n")[0]}`);
      else if (v.mark !== x.mark)
        errs.push(`${at}.example: draws as ${v.mark}, not ${x.mark}; fix the example or the mark`);
    });
  });
  return errs.length ? { ok: false, error: errs.slice(0, 8).join("\n") } : { ok: true, presets: r.data };
}
