// What a card on the run canvas is called, and the calls behind it: for whatever shows a card in full, on the page
// (the Inspector) or as text (`legible.ts`).

import type { AgentEvent, ContentBlock } from "./events.ts";
import type { SceneNode } from "./scene.ts";

/** What a card is called where something else names it. */
export function cardName(n: SceneNode): string {
  switch (n.type) {
    case "source":
    case "deliverable":
      return n.title;
    case "choice":
      return n.text;
    case "turn":
      return n.many ? `Turn ${n.n}` : "The instructions";
    case "answer":
      return "Answer";
    case "changes":
      return n.files.length === 1 ? "1 file changed" : `${n.files.length} files changed`;
    case "goal":
      return "This run";
    case "visual":
      return n.visual.title;
    case "attachment":
      return n.name;
    case "thought":
      return "Thinking";
    case "marker":
      return n.text;
    default:
      return "label" in n && n.label ? n.label : n.type;
  }
}

/** A tool call as it was recorded. */
export interface CallRecord {
  id: string;
  name: string;
  input: unknown;
  result?: { text: unknown; structured: unknown; isError: boolean };
  events: AgentEvent[];
}

/** The raw events of these tool calls, with any permission or question trail. Linear in the run. */
export function callsOf(events: readonly AgentEvent[], toolIds: readonly string[]): CallRecord[] {
  const want = new Set(toolIds);
  const byId = new Map<string, CallRecord>();
  const controlTool = new Map<string, string>(); // control id -> tool_use id
  for (const ev of events) {
    if (ev.type === "argus") {
      const { id = "", tool_use_id: tid } = ev as { id?: string; tool_use_id?: string };
      if (ev.subtype === "control_request" && tid && byId.has(tid)) controlTool.set(id, tid);
      const owner = controlTool.get(id);
      if (owner && ev.subtype?.startsWith("control_")) byId.get(owner)?.events.push(ev);
      continue;
    }
    const content = (ev as { message?: { content?: unknown } }).message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content as ContentBlock[]) {
      if (b.type === "tool_use" && want.has(String(b.id)))
        byId.set(String(b.id), { id: String(b.id), name: String(b.name), input: b.input, events: [ev] });
      if (b.type === "tool_result" && want.has(String(b.tool_use_id))) {
        const t = byId.get(String(b.tool_use_id));
        if (!t) continue;
        t.result = {
          text: b.content,
          structured: (ev as { tool_use_result?: unknown }).tool_use_result,
          isError: !!b.is_error,
        };
        t.events.push(ev);
      }
    }
  }
  return [...byId.values()];
}
