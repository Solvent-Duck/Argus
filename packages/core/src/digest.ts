// A session at a glance, folded from its events one at a time: what was last asked, the steps it took, its plan, what
// it is waiting for and what it last said. For looking in on a session from the fleet, where the canvas's whole run
// state (its sources, claims, visuals and layout) would be work for nothing. Any provider's events will do.

import { toolVerb } from "./cursor.ts";
import type { AgentEvent, ArgusEvent, ControlKind } from "./events.ts";
import { isPlaceholderTurn } from "./ingest/shared.ts";
import { type Control, pendingControl } from "./state.ts";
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
  waiting: { id: string; text: string; control: Control }[];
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

/** What a request for permission, a question or a plan asks of someone, in a line. */
function asksFor({ kind, tool, input }: Control): string {
  if (kind === "question") {
    const [q] = Array.isArray(input.questions) ? (input.questions as { question?: unknown }[]) : [];
    return typeof q?.question === "string" ? `Asks: ${q.question}` : "Asks you a question";
  }
  if (kind === "plan") return "Wants you to approve its plan";
  return kind === "permission" && tool ? `Asks before: ${stepLabel(tool, input)}` : "Waits for your answer";
}

/** The tools whose request for permission is a question or a plan to look at. */
const ASKS: Record<string, ControlKind> = { AskUserQuestion: "question", ExitPlanMode: "plan" };
const STATUS = "status";
/** Whether a watched session's request is one its hook holds open for an answer from here. */
export const isAsk = (controlId: string): boolean => /^ask-\d+-[0-9a-f]+$/.test(controlId);

/** Keeps `waiting` as an event leaves it. A watched session says what it waits for with its status: only the last,
 * except for requests with an id, which say when each is over. */
export function waitingAfter(waiting: SessionDigest["waiting"], e: AgentEvent): SessionDigest["waiting"] {
  if (e.type === "result") return [];
  if (e.type !== "argus") return waiting;
  const a = e as ArgusEvent;
  const add = (control: Control) => [
    ...waiting.filter((w) => w.id !== control.id),
    { id: control.id, text: asksFor(control), control },
  ];
  if (a.subtype === "control_request") return add(pendingControl(a, a._t ?? 0));
  if (a.subtype === "control_response" || a.subtype === "control_cancelled")
    return waiting.filter((w) => w.id !== a.id);
  if (a.subtype !== "session") return waiting;
  if (a.asks) return add(pendingControl({ id: STATUS, kind: ASKS[a.asks.tool] ?? "permission", ...a.asks }, a._t ?? 0));
  return waiting.filter((w) => w.id !== STATUS && w.id !== a.over && (a.state === "requires_action" || !isAsk(w.id)));
}

/** Adds one event to a digest, in place. Events older than the page expects are upgraded before they get here. */
export function digest(d: SessionDigest, e: AgentEvent): SessionDigest {
  d.waiting = waitingAfter(d.waiting, e);
  if (e.type === "argus") {
    const a = e as unknown as { subtype: string; id?: string; text?: string };
    if (a.subtype === "turn" && !isPlaceholderTurn(a.text)) {
      // an event the provider sent as a prompt is not something anyone asked
      const said = unwrapPrompt(a.text) || (d.asked ? "" : promptTitle(a.text, 400));
      if (said) d.asked = said;
      d.finished = false;
    }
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
  }
  return d;
}
