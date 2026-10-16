// The in-process `argus` MCP server: tools the agent calls to put things on the canvas, and the two `/setup` uses
// to tailor how the canvas draws the agent's other tools.
//  - present_*: charts and key findings. They only validate and acknowledge; the canvas draws from the tool call
//    in the event stream, so a recording replays the same visuals with no server involved.
//  - declare_claim, cite_figure: the research lens (claims to weigh sources against, key figures in the answer).
//  - list_capabilities, save_toolkit: what the agent can use, and saving toolkit entries for it. Saving is not
//    in the allow-list, so the user approves it on a permission card first.
// Validation errors go back to the agent so it can fix its call.

import {
  type AnyZodRawShape,
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { parseVisual, toolkitEntrySchema, VISUAL_KINDS, type VisualKind, visualInputShapes } from "@argus/core";
import { z } from "zod";

export const ARGUS_SERVER = "argus";

/** What the server needs from the session it runs in. */
export interface ArgusHooks {
  /** everything `list_capabilities` reports */
  capabilities?(): Promise<unknown>;
  /** validates and saves toolkit entries; throws with a message for the agent */
  saveToolkit?(entries: unknown, replace: boolean): { saved: number; total: number; file: string };
  /** asks a teammate (by name or id) and waits for their answer; only offered in sessions with a team */
  consult?(agent: string, question: string, signal?: AbortSignal): Promise<{ text: string; ok: boolean }>;
  /** shares a note with the team; returns what to tell the agent */
  postNote?(text: string): string;
  /** the notes teammates posted since this agent last read them, as text */
  readNotes?(): string;
}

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

/** A fresh server per agent: it remembers which ids it has shown so it can tell a revision from a new visual. */
export function createArgusServer(hooks: ArgusHooks = {}): McpSdkServerConfigWithInstance {
  const shown = new Set<string>();
  const visuals = VISUAL_KINDS.map((kind) =>
    tool(
      `present_${kind}`,
      DESCRIPTIONS[kind] + GUIDANCE,
      visualInputShapes[kind] as AnyZodRawShape,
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
    tools: [...visuals, ...research, ...setup, ...team, ...notes],
  });
}
