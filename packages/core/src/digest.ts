// A session at a glance, folded from its events one at a time: what was last asked, the steps it took, its plan, what
// it is waiting for and what it last said. For looking in on a session from the fleet, where the canvas's whole run
// state (its sources, claims, visuals and layout) would be work for nothing. Any provider's events will do.

import { toolVerb } from "./cursor.ts";
import type { AgentEvent } from "./events.ts";
import { isPlaceholderTurn } from "./ingest/shared.ts";
import { promptTitle, stripMarkers, unwrapPrompt } from "./text.ts";

export interface DigestStep {
  id: string;
  label: string;
  status: "running" | "done" | "failed";
}
export interface SessionDigest {
  /** the last prompt, in the person's own words where it has any */
  asked: string;
  /** the last steps, oldest first, and how many there were in all */
  steps: DigestStep[];
  count: number;
  plan: { text: string; status: string }[];
  /** what it waits on you for: a call to allow, a question, a plan */
  waiting: { id: string; text: string }[];
  /** its latest words, and whether they ended its turn */
  said: string;
  finished: boolean;
}

/** How many steps are kept. */
export const DIGEST_STEPS = 12;

export const freshDigest = (): SessionDigest => ({
  asked: "",
  steps: [],
  count: 0,
  plan: [],
  waiting: [],
  said: "",
  finished: false,
});

/** The parts of a content block a digest reads. */
interface Part {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  is_error?: boolean;
}
const blocks = (e: AgentEvent): Part[] => {
  const content = (e as { message?: { content?: unknown } }).message?.content;
  return Array.isArray(content) ? content : [];
};
/** Steps that keep the agent's own books rather than do anything. */
const QUIET = new Set(["TodoWrite", "mcp__argus__begin_task", "mcp__argus__update_task"]);

/** A call as a step, in words that hold while it runs and after: the command itself, not "Running" it. */
const stepLabel = (name: string, input: Record<string, unknown>): string => {
  if (name === "AskUserQuestion") return "Asked a question";
  if (name === "ExitPlanMode") return "Proposed a plan";
  return toolVerb(name, input)
    .replace(/^Running /, "")
    .replace(/^Reading /, "Read ")
    .replace(/^Searching /, "Search ");
};

const waitingFor = (e: { kind?: unknown; tool?: unknown; input?: unknown }): string => {
  if (e.kind === "question") return "Asks you a question";
  if (e.kind === "plan") return "Wants you to approve its plan";
  if (e.kind !== "permission" || typeof e.tool !== "string") return "Waits for your answer";
  return `Asks before: ${stepLabel(e.tool, (e.input ?? {}) as Record<string, unknown>)}`;
};

/** Adds one event to a digest, in place. Events older than the page expects are upgraded before they get here. */
export function digest(d: SessionDigest, e: AgentEvent): SessionDigest {
  if (e.type === "argus") {
    const a = e as unknown as { subtype: string; id?: string; text?: string };
    if (a.subtype === "turn" && !isPlaceholderTurn(a.text)) {
      // an event the provider sent as a prompt is not something anyone asked
      const said = unwrapPrompt(a.text) || (d.asked ? "" : promptTitle(a.text, 400));
      if (said) d.asked = said;
      d.finished = false;
    } else if (a.subtype === "control_request")
      d.waiting = [...d.waiting, { id: String(a.id), text: waitingFor(e as never) }];
    else if (a.subtype === "control_response" || a.subtype === "control_cancelled")
      d.waiting = d.waiting.filter((w) => w.id !== a.id);
    return d;
  }
  // a sub-agent's steps are its own; the call that started it stands for them
  if ((e as { parent_tool_use_id?: unknown }).parent_tool_use_id) return d;
  if (e.type === "assistant")
    for (const b of blocks(e)) {
      if (b.type === "text" && b.text?.trim()) {
        d.said = stripMarkers(b.text);
        d.finished = false;
      }
      if (b.type !== "tool_use" || !b.name) continue;
      const input = (b.input ?? {}) as Record<string, unknown>;
      if (b.name === "TodoWrite" && Array.isArray(input.todos))
        d.plan = (input.todos as { content?: unknown; status?: unknown }[]).map((t) => ({
          text: String(t?.content ?? ""),
          status: String(t?.status ?? ""),
        }));
      if (QUIET.has(b.name)) continue;
      d.count++;
      d.steps = [
        ...d.steps.slice(1 - DIGEST_STEPS),
        { id: String(b.id), label: stepLabel(b.name, input), status: "running" },
      ];
    }
  if (e.type === "user")
    for (const b of blocks(e)) {
      if (b.type !== "tool_result") continue;
      d.steps = d.steps.map((s) => (s.id === b.tool_use_id ? { ...s, status: b.is_error ? "failed" : "done" } : s));
    }
  if (e.type === "result") {
    const r = (e as { result?: unknown }).result;
    if (typeof r === "string" && r.trim()) d.said = stripMarkers(r);
    d.finished = true;
    // a call still open when the turn ends was cut off by it
    d.steps = d.steps.map((s) => (s.status === "running" ? { ...s, status: "done" } : s));
    d.waiting = [];
  }
  return d;
}
