// The in-process `argus` MCP server: tools the agent calls to put things on the canvas, and the two `/setup` uses
// to tailor how the canvas draws the agent's other tools.
//  - present_view, present_callout: views (data + intent; the chooser picks the chart) and key findings. They only
//    validate and acknowledge; the canvas draws from the tool call in the event stream, so a recording replays the
//    same visuals with no server involved. The older present_metric, _bar and _donut stay readable in recordings
//    but are no longer offered: present_view covers them.
//  - present_entities, present_findings, present_message: objects with fixed looks (companies and people with a fit
//    score, risks with a severity, a drafted message). Lists merge by item id, so the agent sends only what changed;
//    a send whose recipients and subject match a message shows that envelope on its permission card.
//  - begin_task, update_task: the deliverable, a checklist and bottom line the Board shows while the agent works.
//  - declare_claim, cite_figure: the research lens (claims to weigh sources against, key figures in the answer).
//  - list_capabilities, save_toolkit: what the agent can use, and saving toolkit entries for it. Saving is not
//    in the allow-list, so the user approves it on a permission card first.
// Validation errors go back to the agent so it can fix its call, as "Fix and call again:" and one `path: message`
// line per problem. The tools that put things on the canvas check their input with the core parsers rather than
// letting the MCP server reject it first (see `selfChecked`), so a malformed call gets those lines too.

import {
  type AnyZodRawShape,
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import {
  allPresets,
  beginTaskShape,
  chooseView,
  describe,
  entitiesShape,
  findingsShape,
  findPreset,
  mergeSummary,
  messageShape,
  type ObjectKind,
  outlineOf,
  PRESET_LIST,
  type Preset,
  parseObject,
  parseTaskOp,
  parseVisual,
  presetGuide,
  presetSchema,
  toolkitEntrySchema,
  updateTaskShape,
  type VisualKind,
  viewSpecSchema,
  visualInputShapes,
} from "@argus/core";
import { z } from "zod";

export const ARGUS_SERVER = "argus";

/** What the server needs from the session it runs in. */
export interface ArgusHooks {
  /** everything `list_capabilities` reports */
  capabilities?(): Promise<unknown>;
  /** validates and saves toolkit entries; throws with a message for the agent */
  saveToolkit?(entries: unknown, replace: boolean): { saved: number; total: number; file: string };
  /** the team's presets (built-ins are always there) */
  presets?(): Preset[];
  /** validates and saves the team's presets; throws with a message for the agent */
  savePresets?(presets: unknown, replace: boolean): { saved: number; total: number; file: string };
  /** asks a teammate (by name or id) and waits for their answer; only offered in sessions with a team */
  consult?(agent: string, question: string, signal?: AbortSignal): Promise<{ text: string; ok: boolean }>;
  /** shares a note with the team; returns what to tell the agent */
  postNote?(text: string): string;
  /** the notes teammates posted since this agent last read them, as text */
  readNotes?(): string;
}

/** The `present_<kind>` tools still offered; the other kinds are drawn through present_view. */
export const OFFERED_VISUALS: VisualKind[] = ["callout"];

const DESCRIPTIONS: Record<VisualKind, string> = {
  metric:
    "Show one key number on the canvas, optionally with a change against a baseline and a trend line. Use for a headline figure the answer rests on.",
  bar: "Show a bar chart on the canvas: compare values across categories, optionally as several series, grouped or stacked. Use for comparisons and rankings.",
  donut:
    "Show a donut chart on the canvas: how one whole divides into 3-6 parts. Use for shares and mixes at a glance; for close values or more parts use present_bar.",
  callout:
    "Show a key finding, decision or caveat on the canvas as a short highlighted statement. Use sparingly for the few conclusions that matter most.",
};

const GUIDANCE =
  " Pass `ref` for where the numbers came from (a URL you read, or tool:<tool_use id> for something you computed) so the canvas can check it. Reuse an `id` to revise a visual. Keep it to the few visuals that carry the answer.";

/** Tools the session allows without asking. `save_toolkit` is left out on purpose. */
export const ARGUS_READ_ONLY = [
  "present_view",
  "present_entities",
  "present_findings",
  "present_message",
  "begin_task",
  "update_task",
  "declare_claim",
  "cite_figure",
  "list_capabilities",
  "consult_agent",
  "post_note",
  "read_notes",
].map((t) => `mcp__${ARGUS_SERVER}__${t}`);

const text = (t: string, isError = false) => ({
  ...(isError ? { isError: true } : {}),
  content: [{ type: "text" as const, text: t }],
});

/**
 * A tool shape whose JSON Schema is unchanged, so the model still sees every type, limit and description, but whose
 * properties never fail the MCP server's own check: each falls back to the value it was given. The handler then
 * validates with the core parser and answers in our format; otherwise the MCP SDK refuses the call before the
 * handler runs and the agent reads a raw dump of zod issues.
 */
export function selfChecked(shape: Record<string, unknown>): AnyZodRawShape {
  return Object.fromEntries(
    Object.entries(shape).map(([k, v]) => {
      const s = v as z.ZodType;
      // writing the JSON Schema calls the catch with no ctx and shows what it returns as the default: keep the
      // property's own default there
      const empty = s.safeParse(undefined);
      const fallback = empty.success ? empty.data : undefined;
      return [k, s.catch((ctx?: { input: unknown }) => (ctx ? ctx.input : fallback))];
    }),
  ) as AnyZodRawShape;
}

/** A fresh server per agent: it remembers which ids it has shown so it can tell a revision from a new visual. */
export function createArgusServer(hooks: ArgusHooks = {}): McpSdkServerConfigWithInstance {
  const shown = new Set<string>();
  const visuals = OFFERED_VISUALS.map((kind) =>
    tool(
      `present_${kind}`,
      DESCRIPTIONS[kind] + GUIDANCE,
      selfChecked(visualInputShapes[kind]),
      async (args: Record<string, unknown>) => {
        const r = parseVisual({ kind, ...args });
        if (!r.ok) return text(`Not shown. Fix and call again:\n${r.error}`, true);
        const again = shown.has(r.visual.id);
        shown.add(r.visual.id);
        return text(`${again ? "Updated" : "Shown"} on the canvas: "${r.visual.title}" (${r.visual.id}).`);
      },
      { annotations: { readOnlyHint: true }, alwaysLoad: true },
    ),
  );

  const view = tool(
    "present_view",
    "Show data on the canvas. Describe it rather than drawing it: typed fields, one object per row (each with a ref), and the intent, the thing a reader should see (compare, trend, composition, distribution, relationship, flow, status, sequence, rank). The best chart for the data and intent is chosen and drawn for you (metric, bar, line, area, donut, heatmap, table, point for two numbers, waterfall for a bridge between totals, funnel for narrowing stages, timeline for dated events, facet for small multiples); suggest a mark only when you are sure. If none fits what you wanted (a Sankey, a map), say so in unmet. Use emphasis for at most two things not to miss. Reuse an id to revise a view.",
    selfChecked(viewSpecSchema.shape),
    async (args: Record<string, unknown>) => {
      const r = chooseView(args);
      if (!r.ok) return text(`Not shown. Fix and call again:\n${r.error}`, true);
      const { id, title } = r.visual;
      const again = shown.has(id);
      shown.add(id);
      const how = r.candidates.find((c) => c.mark === r.mark);
      const notes = r.warnings.map((w) => `\nNote: ${w}`).join("");
      return text(
        `${again ? "Updated" : "Shown"} on the canvas as ${how ? describe(how) : r.mark}: "${title}" (${id}).${notes}`,
      );
    },
    { annotations: { readOnlyHint: true }, alwaysLoad: true },
  );

  // objects: the item ids each list holds, so a call can be answered with what it added, revised or removed
  const lists = new Map<string, Set<string>>();
  const object = (name: string, kind: ObjectKind, description: string, shape: Record<string, unknown>) =>
    tool(
      name,
      description,
      selfChecked(shape),
      async (args: Record<string, unknown>) => {
        const r = parseObject(kind, args);
        if (!r.ok) return text(`Not shown. Fix and call again:\n${r.error}`, true);
        const v = r.visual;
        const again = shown.has(v.id);
        shown.add(v.id);
        if (v.kind === "message")
          return text(
            `${again ? "Revised" : "Drafted"} on the canvas: "${v.title}" (${v.id}, ${v.status}). When you send it, the person approving the send sees this envelope; send it with the same recipients and subject.`,
          );
        const before = lists.get(v.id) ?? new Set<string>();
        const summary = mergeSummary(before, v);
        const after = new Set(before);
        for (const id of v.remove ?? []) after.delete(id);
        for (const x of v.items) after.add(x.id);
        lists.set(v.id, after);
        return text(`${summary}: "${v.title}" (${v.id}).`);
      },
      { annotations: { readOnlyHint: true }, alwaysLoad: true },
    );
  const objects = [
    object(
      "present_entities",
      "entity",
      "Show companies, people, funds or products on the canvas as cards, each with a name, a one-line subtitle, up to 4 facts, refs and, when you are screening, a fit score (0-100) with the reason. Items are keyed by id: call again with the same list id and only the new or changed items, or ids in remove. Best fits are shown first.",
      entitiesShape,
    ),
    object(
      "present_findings",
      "finding",
      "Show risks, issues or red flags on the canvas, each with a severity (critical, high, medium, low, info), a one or two sentence statement, an area, evidence refs and a status (open or mitigated). Items are keyed by id: call again with only the new or changed findings. The worst open findings are shown first.",
      findingsShape,
    ),
    object(
      "present_message",
      "message",
      "Show a message you will send on the canvas as an envelope: channel, recipients, subject, the ask (the one thing you want from them, in a line), a deadline, and the body. Present it before sending; the person approving the send sees this envelope, with what changed since your previous draft. Reuse the id to revise.",
      messageShape,
    ),
  ];

  // deliverables this agent has begun, so an update to an unknown id can be refused with a fix
  const begun = new Set<string>();
  const tasks = [
    tool(
      "begin_task",
      `Declare what you are producing at the start of a task: an id, a title, its goal and an outline of the 3-8 steps or sections it will cover, or a preset (${PRESET_LIST}) that brings a standard outline and suggests the views that usually carry that work. People watching the board see it as a checklist that fills in, with your bottom line, before the answer exists. Call again with the same id to retitle or add steps.`,
      selfChecked(beginTaskShape),
      async (args: Record<string, unknown>) => {
        const r = parseTaskOp("mcp__argus__begin_task", args);
        if (!r.ok || r.op.op !== "begin") return text(`Not started. Fix and call again:\n${r.ok ? "" : r.error}`, true);
        const b = r.op.data;
        const team = hooks.presets?.() ?? [];
        const preset = b.preset ? findPreset(b.preset, team) : undefined;
        if (b.preset && !preset)
          return text(
            `Not started. Fix and call again:\npreset: "${b.preset}" is not a preset here; use one of ${allPresets(team)
              .map((p) => p.id)
              .join(", ")}, or give an outline instead`,
            true,
          );
        const again = begun.has(b.id);
        begun.add(b.id);
        const steps = outlineOf(b, team);
        return text(
          [
            `${again ? "Updated" : "Started"} "${b.title}" with ${steps.length} steps (${steps.join(", ")}). Mark steps and keep the bottom line current with update_task; place views in it with present_view's deliverable: "${b.id}".`,
            ...(preset ? ["", presetGuide(preset)] : []),
          ].join("\n"),
        );
      },
      { annotations: { readOnlyHint: true }, alwaysLoad: true },
    ),
    tool(
      "update_task",
      "Update a deliverable you began: step statuses (todo, doing, done, blocked, with an optional note), the bottom line (the conclusion so far in one line, with a verdict only when the task calls for a decision), and lead, the view to show first. Call it when something changes, not on every tool call.",
      selfChecked(updateTaskShape),
      async (args: Record<string, unknown>) => {
        const r = parseTaskOp("mcp__argus__update_task", args);
        if (!r.ok) return text(`Not updated. Fix and call again:\n${r.error}`, true);
        if (!begun.has(r.op.data.id))
          return text(`Not updated: there is no task "${r.op.data.id}". Call begin_task with that id first.`, true);
        return text("Updated.");
      },
      { annotations: { readOnlyHint: true }, alwaysLoad: true },
    ),
  ];

  const research = [
    tool(
      "declare_claim",
      "Declare a specific claim you will weigh sources against. The canvas shows it with a tally of the sources that support or dispute it. Use for at most 4 claims a run.",
      { claim: z.string().min(3).max(200).describe("the claim, as one short sentence") },
      async () => text("Noted. The canvas will weigh the sources you read against this claim."),
      { annotations: { readOnlyHint: true }, alwaysLoad: true },
    ),
    tool(
      "cite_figure",
      "Cite a key figure your final answer rests on, with where it came from, so the canvas can trace it. Use for at most 6 figures, before writing the answer.",
      {
        label: z.string().min(1).max(80).describe("what the number is, e.g. 'Q4 Brent average'"),
        value: z.string().min(1).max(40).describe("the number with its unit, e.g. '$85/b'"),
        ref: z
          .string()
          .min(1)
          .max(500)
          .describe("the source URL you read it from, or tool:<tool_use id> if you computed it"),
      },
      async () => text("Cited on the canvas."),
      { annotations: { readOnlyHint: true }, alwaysLoad: true },
    ),
  ];

  const setup = [
    tool(
      "list_capabilities",
      "List what you can use in this session: MCP servers and their tools (with annotations), connectors, skills, slash commands and sub-agents, plus the toolkit entries that already tell the canvas how to draw them, which tools have none yet, and the icons, kinds and lanes an entry may use.",
      {},
      async () => {
        if (!hooks.capabilities) return text("Capabilities are not available in this session.", true);
        return text(JSON.stringify(await hooks.capabilities(), null, 1));
      },
      { annotations: { readOnlyHint: true } },
    ),
    tool(
      "save_toolkit",
      "Save toolkit entries that tell the canvas how to draw tools: one entry per tool, server glob (mcp__<server>__*) or skill (skill:<name>). Entries are data only: a kind, a lane, an icon from the allowed set, and templates like 'Linear · {input.title}' or '{result.identifier}' over the call's input and result. The user reviews and approves the entries before they are saved. Entries merge into the saved toolkit by `match` unless `replace` is set.",
      {
        entries: z.array(toolkitEntrySchema).min(1).max(200),
        replace: z
          .boolean()
          .optional()
          .describe("drop all saved entries first (only when the user asked to redo everything)"),
      },
      async (args: { entries: unknown; replace?: boolean }) => {
        if (!hooks.saveToolkit) return text("Saving a toolkit is not available in this session.", true);
        try {
          const r = hooks.saveToolkit(args.entries, !!args.replace);
          return text(
            `Saved ${r.saved} entr${r.saved === 1 ? "y" : "ies"} (${r.total} in the toolkit) to ${r.file}. The canvas now draws those tools with them.`,
          );
        } catch (err) {
          return text(`Not saved. Fix and call again:\n${(err as Error).message}`, true);
        }
      },
    ),
    tool(
      "save_presets",
      "Save the team's task presets: starting points for kinds of task they do often (an IC memo, a market map, a vendor review), each with an outline, what its bottom line says, whether it ends in a verdict, and the views and objects that usually carry it. Every present_view panel needs a small example and the mark it must draw as; the save is refused if the chooser draws it differently. Reusing a built-in id replaces it for the team. The user reviews the presets before they are saved; they merge by id unless `replace` is set.",
      {
        presets: z.array(presetSchema).min(1).max(40),
        replace: z
          .boolean()
          .optional()
          .describe("drop all saved presets first (only when the user asked to redo them)"),
      },
      async (args: { presets: unknown; replace?: boolean }) => {
        if (!hooks.savePresets) return text("Saving presets is not available in this session.", true);
        try {
          const r = hooks.savePresets(args.presets, !!args.replace);
          return text(
            `Saved ${r.saved} preset${r.saved === 1 ? "" : "s"} (${r.total} for the team) to ${r.file}. begin_task can use them now.`,
          );
        } catch (err) {
          return text(`Not saved. Fix and call again:\n${(err as Error).message}`, true);
        }
      },
    ),
  ];

  const team = hooks.consult
    ? [
        tool(
          "consult_agent",
          "Ask a teammate in this session a question and wait for their answer, which comes back as this tool's result. Use it when a teammate's role fits the question better than yours, or to check your work with them; don't ask them to repeat work you can do yourself. Ask one clear, self-contained question: they don't see your conversation.",
          {
            agent: z.string().min(1).max(80).describe("the teammate's name, as your instructions list it"),
            question: z.string().min(3).max(4000).describe("what you want from them, with the context they need"),
          },
          async (args: { agent: string; question: string }, extra: unknown) => {
            const signal = (extra as { signal?: AbortSignal } | undefined)?.signal;
            try {
              const r = await (hooks.consult as NonNullable<ArgusHooks["consult"]>)(args.agent, args.question, signal);
              return text(r.text, !r.ok);
            } catch (err) {
              return text((err as Error).message, true);
            }
          },
          { annotations: { readOnlyHint: true }, alwaysLoad: true },
        ),
      ]
    : [];
  const { postNote, readNotes } = hooks;
  const notes =
    postNote && readNotes
      ? [
          tool(
            "post_note",
            "Share a finding with your teammates without asking anyone: a fact, a source worth reading, a decision, or what you are working on so nobody duplicates it. Teammates see it when they call read_notes. Keep it short and self-contained.",
            { text: z.string().min(3).max(2000).describe("the note, with any URL or file it rests on") },
            async (args: { text: string }) => text(postNote(args.text)),
            { annotations: { readOnlyHint: true }, alwaysLoad: true },
          ),
          tool(
            "read_notes",
            "Read the notes your teammates posted since you last read them. Check before starting a piece of work, so you build on what they found.",
            {},
            async () => text(readNotes()),
            { annotations: { readOnlyHint: true }, alwaysLoad: true },
          ),
        ]
      : [];

  return createSdkMcpServer({
    name: ARGUS_SERVER,
    version: "0.2.0",
    tools: [view, ...visuals, ...objects, ...tasks, ...research, ...setup, ...team, ...notes],
  });
}
