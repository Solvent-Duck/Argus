// Deliverables: the work product of a task, declared up front and filled in as the agent works, so anyone glancing
// at the Board sees its shape (a checklist of steps), its bottom line and its lead view before the answer exists.
// The agent calls `begin_task` once with an outline (or a preset that brings one, presets.ts), `update_task` as
// things settle, and places views in it with `present_view`'s `deliverable`. Pure data, like visuals: the adapter
// folds the calls into `RunState.deliverables`.

import { z } from "zod";
import { findPreset, PRESET_LIST, type Preset } from "./presets.ts";
import { visualId } from "./visual.ts";

export const BEGIN_TASK_TOOL = "mcp__argus__begin_task";
export const UPDATE_TASK_TOOL = "mcp__argus__update_task";

export const STEP_STATUS = ["todo", "doing", "done", "blocked"] as const;
export type StepStatus = (typeof STEP_STATUS)[number];
export const STANCES = ["go", "hold", "no-go", "n/a"] as const;
export type Verdict = (typeof STANCES)[number];
export const CONFIDENCE = ["low", "medium", "high"] as const;
export type Confidence = (typeof CONFIDENCE)[number];

/** Steps kept per deliverable; an update that adds more is told so. */
export const MAX_STEPS = 16;

const label = z.string().trim().min(1).max(80);

export const beginTaskShape = {
  id: visualId.describe("Your id for this deliverable; reuse it in update_task and in present_view's deliverable"),
  title: z.string().trim().min(1).max(100).describe("What you are producing, e.g. 'Acme Health diligence'"),
  goal: z.string().trim().min(1).max(240).optional().describe("What it is for, e.g. 'Go / no-go for IC on Friday'"),
  preset: visualId
    .optional()
    .describe(
      `A starting point for common kinds of task (${PRESET_LIST}, or one of your team's): it brings an outline if you give none, and the result suggests the views that usually carry that work`,
    ),
  outline: z
    .array(label)
    .min(1)
    .max(12)
    .optional()
    .describe(
      "The steps or sections the work will cover, in order; shown as a checklist that fills in as you go. Optional with a preset",
    ),
};
export const beginTaskSchema = z
  .strictObject(beginTaskShape)
  .refine((b) => b.outline || b.preset, { message: "give an outline, or a preset that brings one", path: ["outline"] });
export type BeginTask = z.output<typeof beginTaskSchema>;

/** The steps a begin_task call starts with: its own outline, else its preset's (a team's preset first). */
export function outlineOf(b: BeginTask, team: readonly Preset[] = []): string[] {
  return b.outline ?? (b.preset ? (findPreset(b.preset, team)?.outline ?? []) : []);
}

const stepUpdate = z.union([
  z.enum(STEP_STATUS),
  z.strictObject({ status: z.enum(STEP_STATUS), note: z.string().trim().min(1).max(120).optional() }),
]);

export const updateTaskShape = {
  id: visualId.describe("The id you gave begin_task"),
  title: z.string().trim().min(1).max(100).optional(),
  bottom_line: z
    .strictObject({
      line: z.string().trim().min(1).max(160).describe("The conclusion so far, in one line a reader can act on"),
      verdict: z.enum(STANCES).optional().describe("Only when the task calls for a decision"),
      confidence: z.enum(CONFIDENCE).optional(),
    })
    .optional()
    .describe("Keep it current: it is the first thing anyone watching reads"),
  steps: z
    .record(label, stepUpdate)
    .optional()
    .describe(
      "Step label -> todo | doing | done | blocked (or {status, note}). A label not in the outline adds a step",
    ),
  lead: visualId.optional().describe("The id of the view to show first, e.g. on the Board"),
};
export const updateTaskSchema = z
  .strictObject(updateTaskShape)
  .refine(
    (u) => u.title !== undefined || u.bottom_line !== undefined || u.steps !== undefined || u.lead !== undefined,
    { message: "give at least one of title, bottom_line, steps or lead" },
  );
export type UpdateTask = z.output<typeof updateTaskSchema>;

/** The system-prompt addendum for deliverables: declare the work up front, keep it current. */
export const TASK_INSTRUCTIONS = [
  "People watch your work on a board, without reading your messages. At the start of each task, call mcp__argus__begin_task with an id, a title for what you are producing, its goal, and an outline: the 3 to 8 steps or sections the work will cover. A one-line question needs no task.",
  `For common kinds of task, name a preset (${PRESET_LIST}) instead of or as well as an outline: it brings a standard outline and its result suggests the views that usually carry that work.`,
  "As you work, call mcp__argus__update_task: mark steps doing, done or blocked as they change, and keep bottom_line current with the conclusion so far in one line a reader can act on (with a verdict only when the task calls for a decision). Place views in the deliverable with present_view's deliverable field, and set lead to the view that says the most at a glance.",
  "Update when something changes, not on every tool call. Do not mention these tools.",
].join(" ");

export type TaskOp = { op: "begin"; data: BeginTask } | { op: "update"; data: UpdateTask };

/** Validates a task tool's input; errors are written for the agent, one `path: message` per line. */
export function parseTaskOp(tool: string, input: unknown): { ok: true; op: TaskOp } | { ok: false; error: string } {
  const begin = tool === BEGIN_TASK_TOOL;
  const r = begin ? beginTaskSchema.safeParse(input) : updateTaskSchema.safeParse(input);
  if (!r.success)
    return {
      ok: false,
      error: r.error.issues
        .slice(0, 6)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("\n"),
    };
  return {
    ok: true,
    op: begin ? { op: "begin", data: r.data as BeginTask } : { op: "update", data: r.data as UpdateTask },
  };
}

export interface Step {
  label: string;
  status: StepStatus;
  note?: string;
  /** when its status last changed */
  t: number;
}

export interface BottomLine {
  line: string;
  verdict?: Verdict;
  confidence?: Confidence;
  t: number;
}

export interface Deliverable {
  /** node id, `d:<key>` */
  id: string;
  /** the agent's id */
  key: string;
  title: string;
  goal: string;
  /** the preset it was begun with, if any */
  preset?: string;
  /** "distilled" when the bridge built it from the answer rather than the agent declaring it */
  origin?: "distilled";
  /** the turn it was begun in; it stays in that band */
  turn: number;
  t: number;
  /** when anything in it last changed */
  changedT: number;
  rev: number;
  steps: Step[];
  bottom: BottomLine | null;
  /** node ids of the visuals placed in it, in arrival order */
  panels: string[];
  /** node id of the visual to show first */
  lead: string | null;
}

export interface Progress {
  done: number;
  doing: number;
  blocked: number;
  total: number;
}

export function progressOf(d: Pick<Deliverable, "steps">): Progress {
  const n = (s: StepStatus) => d.steps.filter((x) => x.status === s).length;
  return { done: n("done"), doing: n("doing"), blocked: n("blocked"), total: d.steps.length };
}

export interface Delta {
  /** steps whose status changed */
  steps: number;
  /** of those, steps now done */
  done: number;
  bottom: boolean;
  /** views placed or revised */
  views: number;
  count: number;
  /** "+2 done · new bottom line · 1 view" */
  text: string;
}

/**
 * What changed in a deliverable after `since`, given each visual's last change time. `said` puts a changed panel in
 * words of its own (an object's "+3 findings, 1 critical"); panels it has nothing for count as views.
 */
export function deltaSince(
  d: Deliverable,
  changedAt: (visual: string) => number,
  since: number,
  said: (visual: string) => string | null = () => null,
): Delta {
  const steps = d.steps.filter((s) => s.t > since && s.t > d.t);
  const done = steps.filter((s) => s.status === "done").length;
  const bottom = !!d.bottom && d.bottom.t > since;
  const changed = d.panels.filter((p) => changedAt(p) > since);
  const words = changed.map(said);
  const views = changed.length;
  const plain = words.filter((w) => !w).length;
  const parts = [
    done && `+${done} done`,
    steps.length - done && `${steps.length - done} step${steps.length - done === 1 ? "" : "s"} moved`,
    bottom && "new bottom line",
    ...words.filter(Boolean),
    plain && `${plain} view${plain === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return {
    steps: steps.length,
    done,
    bottom,
    views,
    count: steps.length + (bottom ? 1 : 0) + views,
    text: parts.join(" · "),
  };
}

const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/** Starts a deliverable, or revises one with the same key: a new title or goal, and any new steps appended. */
export function beginDeliverable(
  list: Deliverable[],
  b: BeginTask,
  t: number,
  turn: number,
  team: readonly Preset[] = [],
): Deliverable {
  const prev = list.find((d) => d.key === b.id);
  if (prev) {
    prev.title = b.title;
    if (b.goal) prev.goal = b.goal;
    if (b.preset) prev.preset = b.preset;
    for (const l of outlineOf(b, team))
      if (!prev.steps.some((s) => same(s.label, l)) && prev.steps.length < MAX_STEPS)
        prev.steps.push({ label: l, status: "todo", t });
    prev.changedT = t;
    prev.rev++;
    return prev;
  }
  const d: Deliverable = {
    id: `d:${b.id}`,
    key: b.id,
    title: b.title,
    goal: b.goal ?? "",
    ...(b.preset ? { preset: b.preset } : {}),
    turn,
    t,
    changedT: t,
    rev: 0,
    steps: [...new Set(outlineOf(b, team))].map((label) => ({ label, status: "todo" as const, t })),
    bottom: null,
    panels: [],
    lead: null,
  };
  list.push(d);
  return d;
}

/** Applies an update to the deliverable with its key. Returns it, or null when there is none. */
export function updateDeliverable(list: Deliverable[], u: UpdateTask, t: number): Deliverable | null {
  const d = list.find((x) => x.key === u.id);
  if (!d) return null;
  if (u.title) d.title = u.title;
  if (u.bottom_line) d.bottom = { ...u.bottom_line, t };
  for (const [label, raw] of Object.entries(u.steps ?? {})) {
    const { status, note } = typeof raw === "string" ? { status: raw, note: undefined } : raw;
    let s = d.steps.find((x) => same(x.label, label));
    if (!s) {
      if (d.steps.length >= MAX_STEPS) continue;
      s = { label, status: "todo", t };
      d.steps.push(s);
    }
    if (s.status !== status || (note && note !== s.note)) s.t = t;
    s.status = status;
    if (note) s.note = note;
  }
  if (u.lead) d.lead = `v:${u.lead}`;
  d.changedT = t;
  d.rev++;
  return d;
}
