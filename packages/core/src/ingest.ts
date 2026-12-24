// Sessions started outside Argus report through their provider's hooks. `argus hook <provider>` writes each hook
// call as one line (the provider's own payload, untouched); the bridge reads the lines and this module turns them
// into protocol v2 events, so a watched session records and draws like one Argus started. One mapping per provider.

import { isAsk } from "./digest.ts";
import type { AgentEvent, ArgusSessionState, SessionStatus } from "./events.ts";
import { REPOSITORY } from "./fleet.ts";
import { antigravityHook, antigravitySession } from "./ingest/antigravity.ts";
import { claudeHook } from "./ingest/claude.ts";
import { codexHook } from "./ingest/codex.ts";
import { cursorHook, cursorSession } from "./ingest/cursor.ts";

export * from "./ingest/acp.ts";
export { isPlaceholderTurn, JOINED_TEXT } from "./ingest/shared.ts";

/** One hook call, as `argus hook` wrote it. */
export interface HookLine {
  provider: string;
  /** when the hook ran, epoch ms */
  t: number;
  /** `ARGUS_TASK` and `ARGUS_PARENT` from the agent's environment */
  task?: string;
  parent?: string;
  /**
   * Set when the call came from another machine (over HTTP): that machine's name, and the repository and branch
   * its hook found there, since the bridge cannot look in a folder it does not have.
   */
  host?: string;
  repo?: string;
  branch?: string;
  /** `owner/name` from that folder's `origin` remote */
  repository?: string;
  /** the hook waits for the answer to this request, under this id */
  ask?: string;
  /** the hook held this request open under this id and has let it go: it is asked where the agent runs now */
  released?: string;
  payload: Record<string, unknown>;
}

/** What a mapping remembers about one session between hook calls. Plain data, so it can be rebuilt from a recording. */
export interface IngestState {
  /** the Argus session id its events carry */
  id: string;
  started: boolean;
  turn: number;
  status: SessionStatus | null;
  /** the requests its hooks hold open, and what it would be doing without them */
  asks: string[];
  under: SessionStatus;
  /** the latest turn's prompt, for a provider whose hooks repeat it rather than mark a new turn */
  prompt: string;
  /** sub-agent calls whose agent has not started yet, oldest first, and each started agent's call */
  agentCalls: string[];
  agents: Record<string, string>;
}

export const freshIngest = (id: string): IngestState => ({
  id,
  started: false,
  turn: 0,
  status: null,
  asks: [],
  under: "running",
  prompt: "",
  agentCalls: [],
  agents: {},
});

interface Provider {
  /** the provider's own id for the session a payload belongs to */
  session(payload: Record<string, unknown>): string;
  map(line: HookLine, st: IngestState): AgentEvent[];
}
const bySessionId = (p: Record<string, unknown>) => (typeof p.session_id === "string" ? p.session_id : "");

/**
 * Cursor also runs the hooks in Claude Code's settings file, with its own payload. Those calls arrive from the
 * Claude hook but are not Claude Code's: Cursor's own hooks report the same session, so these are dropped.
 */
const claudeSession = (p: Record<string, unknown>) => ("cursor_version" in p ? "" : bySessionId(p));

const PROVIDERS: Record<string, Provider> = {
  claude: { session: claudeSession, map: claudeHook },
  codex: { session: bySessionId, map: codexHook },
  cursor: { session: cursorSession, map: cursorHook },
  antigravity: { session: antigravitySession, map: antigravityHook },
};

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
      ...(typeof v.host === "string" && v.host ? { host: v.host.slice(0, 120) } : {}),
      ...(typeof v.repo === "string" && v.repo ? { repo: v.repo.slice(0, 500) } : {}),
      ...(typeof v.branch === "string" && v.branch ? { branch: v.branch.slice(0, 250) } : {}),
      ...(typeof v.repository === "string" && REPOSITORY.test(v.repository) ? { repository: v.repository } : {}),
      ...(typeof v.ask === "string" && isAsk(v.ask) ? { ask: v.ask } : {}),
      ...(typeof v.released === "string" && isAsk(v.released) ? { released: v.released } : {}),
      payload: v.payload as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}

/** The Argus session a hook call belongs to (`claude-<the provider's session id>`), or null if it names none. */
export function hookSession(line: HookLine): string | null {
  const sid = PROVIDERS[line.provider]?.session(line.payload);
  if (!sid) return null;
  return `${line.provider}-${sid.replace(/[^\w.-]/g, "_")}`.slice(0, 120);
}

/** The events one hook call adds to its session. Unknown providers and hook events add none. */
export function ingestHook(line: HookLine, st: IngestState): AgentEvent[] {
  const before = line.released ? askOver(line.released, st) : [];
  // it was answered or refused in the meantime: it does not wait anywhere
  if (line.released && !before.length) return [];
  return [...before, ...(PROVIDERS[line.provider]?.map(line, st) ?? [])];
}

/** A request a hook held open is over: the session waits for the others, or goes on with what it was doing. */
export function askOver(id: string, st: IngestState): AgentEvent[] {
  if (!st.asks.includes(id)) return [];
  st.asks = st.asks.filter((a) => a !== id);
  st.status = st.asks.length ? "requires_action" : st.under;
  return [{ type: "argus", subtype: "session", id: st.id, state: st.status, over: id }];
}

/** Rebuilds a session's ingest state from its recording, so a restarted bridge carries on where it stopped. */
export function resumeIngest(id: string, events: readonly AgentEvent[]): IngestState {
  const st = freshIngest(id);
  for (const e of events) {
    if (e.type !== "argus") continue;
    if (e.subtype === "header") st.started = true;
    else if (e.subtype === "turn") {
      st.turn = Math.max(st.turn, (e as { turn: number }).turn);
      st.prompt = (e as { text: string }).text;
    } else if (e.subtype === "session") {
      const s = e as ArgusSessionState;
      st.status = s.state;
      if (s.state !== "requires_action") st.asks = [];
      else if (s.asks?.id) st.asks.push(s.asks.id);
      else st.asks = st.asks.filter((id) => id !== s.over);
    }
  }
  return st;
}
