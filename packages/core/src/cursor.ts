// What an agent's cursor says: the node it sits on as a verb ("Reading nexus.com"), and whether the agent is
// working, idle, waiting on you or done. Derived from `RunState` at a time, so replay and seeking need nothing extra.

import type { RunState } from "./state.ts";
import { clip } from "./text.ts";
import { type CallKind, describeTool } from "./tools.ts";

/**
 * `working`: the agent is producing events. `idle`: still working, but nothing for `CURSOR_IDLE_MS`.
 * `waiting`: blocked on a request to you. `done`: its turn ended.
 */
export type CursorStatus = "working" | "idle" | "waiting" | "done";

/** A working agent with no event for this long shows an idle cursor. */
export const CURSOR_IDLE_MS = 10_000;

/** A live agent reports its status; a recording is working until its turn ends. */
export function isWorking(S: RunState): boolean {
  const status = S.session?.status;
  return status ? status === "running" || status === "starting" : S.turns > 0 && S.phase !== "done";
}

export function cursorStatus(S: RunState, vt: number): CursorStatus {
  for (const c of S.controls.values()) if (c.status === "pending") return "waiting";
  if (!isWorking(S)) return "done";
  return vt - S.lastT > CURSOR_IDLE_MS ? "idle" : "working";
}

const WORK_VERB: Partial<Record<CallKind, (label: string) => string>> = {
  compute: (l) => `Running ${l}`,
  integration: (l) => `Using ${l}`,
  skill: (l) => `Using ${l}`,
  agent: (l) => `Delegating ${l}`,
  resource: (l) => `Reading ${l}`,
  todo: () => "Updating its plan",
  consult: (l) => l.replace(/^Asked /, "Asking "),
  // the cursor stays on a question or plan card once you answer, while the agent takes the answer in
  question: () => "Reading your answer",
  plan: () => "Reading your answer",
};

/** What a tool call is, as the cursor would say it, without a run state: for a session known only by its summary. */
export function toolVerb(name: string, input: Record<string, unknown>): string {
  const d = describeTool(name, input);
  // a shell call's label is the agent's description of it; on a tile the command itself says more
  if (typeof input.command === "string" && input.command.trim())
    return clip(`Running ${input.command.trim().split("\n")[0]}`, 60);
  if (d.role === "search") return clip(`Searching ${d.label}`, 60);
  if (d.role === "read") return clip(`Reading ${d.label}`, 60);
  return clip((WORK_VERB[d.kind] ?? ((l: string) => l))(d.label), 60);
}

/** What the agent is doing on the node its cursor sits on. */
export function cursorVerb(S: RunState, status: CursorStatus = "working"): string {
  if (status === "waiting") return "Waiting for you";
  if (status === "done") return S.turns ? "Done" : "";
  const id = S.cursor;
  if (id === "goal") return "Reading your question";
  if (id === "chat") return "Writing the answer";
  const w = S.workById.get(id);
  if (w) return clip((WORK_VERB[w.kind] ?? ((l: string) => l))(w.label), 60);
  const q = S.queries.find((x) => x.id === id);
  if (q) return clip(`Searching ${q.label}`, 60);
  const s = S.sources.find((x) => x.id === id);
  if (s) return `Reading ${s.domain || clip(s.title, 40)}`;
  const a = S.axes.find((x) => x.id === id);
  if (a) return clip(`Weighing ${a.text}`, 60);
  const f = S.figures.find((x) => x.id === id);
  if (f) return clip(`Noting ${f.label}`, 60);
  const v = S.visuals.find((x) => x.id === id);
  if (v) {
    const verb = { entity: "Listing", finding: "Flagging", message: "Drafting" }[v.visual.kind as string] ?? "Charting";
    return clip(`${verb} ${v.visual.title}`, 60);
  }
  const d = S.deliverables.find((x) => x.id === id);
  if (d) return clip(`Updating ${d.title}`, 60);
  return "Working";
}
