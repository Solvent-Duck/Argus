// Sessions started outside Argus report through their provider's hooks. `argus hook <provider>` writes each hook
// call as one line (the provider's own payload, untouched); the bridge reads the lines and this module turns them
// into protocol v2 events, so a watched session records and draws like one Argus started. One mapping per provider.

import type { AgentEvent, SessionStatus } from "./events.ts";
import { claudeHook } from "./ingest/claude.ts";

export { JOINED_TEXT } from "./ingest/claude.ts";

/** One hook call, as `argus hook` wrote it. */
export interface HookLine {
  provider: string;
  /** when the hook ran, epoch ms */
  t: number;
  /** `ARGUS_TASK` and `ARGUS_PARENT` from the agent's environment */
  task?: string;
  parent?: string;
  payload: Record<string, unknown>;
}

/** What a mapping remembers about one session between hook calls. Plain data, so it can be rebuilt from a recording. */
export interface IngestState {
  /** the Argus session id its events carry */
  id: string;
  started: boolean;
  turn: number;
  status: SessionStatus | null;
  /** sub-agent calls whose agent has not started yet, oldest first, and each started agent's call */
  agentCalls: string[];
  agents: Record<string, string>;
}

export const freshIngest = (id: string): IngestState => ({
  id,
  started: false,
  turn: 0,
  status: null,
  agentCalls: [],
  agents: {},
});

const PROVIDERS: Record<string, (line: HookLine, st: IngestState) => AgentEvent[]> = { claude: claudeHook };

export const HOOK_PROVIDERS = Object.keys(PROVIDERS);

/** Parses a line `argus hook` wrote. Returns null for anything else. */
export function parseHookLine(text: string): HookLine | null {
  try {
    const v = JSON.parse(text) as Partial<HookLine> | null;
    if (!v || typeof v.provider !== "string" || !v.payload || typeof v.payload !== "object") return null;
    return {
      provider: v.provider,
      t: typeof v.t === "number" ? v.t : 0,
      ...(typeof v.task === "string" && v.task ? { task: v.task } : {}),
      ...(typeof v.parent === "string" && v.parent ? { parent: v.parent } : {}),
      payload: v.payload as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}

/** The Argus session a hook call belongs to (`claude-<the provider's session id>`), or null if it names none. */
export function hookSession(line: HookLine): string | null {
  const sid = line.payload.session_id;
  if (typeof sid !== "string" || !sid || !PROVIDERS[line.provider]) return null;
  return `${line.provider}-${sid.replace(/[^\w.-]/g, "_")}`.slice(0, 120);
}

/** The events one hook call adds to its session. Unknown providers and hook events add none. */
export function ingestHook(line: HookLine, st: IngestState): AgentEvent[] {
  return PROVIDERS[line.provider]?.(line, st) ?? [];
}

/** Rebuilds a session's ingest state from its recording, so a restarted bridge carries on where it stopped. */
export function resumeIngest(id: string, events: readonly AgentEvent[]): IngestState {
  const st = freshIngest(id);
  for (const e of events) {
    if (e.type !== "argus") continue;
    if (e.subtype === "header") st.started = true;
    else if (e.subtype === "turn") st.turn = Math.max(st.turn, (e as { turn: number }).turn);
    else if (e.subtype === "session") st.status = (e as { state: SessionStatus }).state;
  }
  return st;
}
