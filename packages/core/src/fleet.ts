// The fleet: every session at once, whoever started it, grouped by repository and branch. Built from session
// summaries rather than run states, so seventy live sessions cost seventy small objects; a session's events load
// only when it is opened.

import type { SessionSummary } from "./events.ts";

/** `input`: blocked on someone. `active`: working. `idle`: its turn ended, or it went quiet. */
export type FleetAttention = "input" | "active" | "idle";

export interface FleetSession {
  session: SessionSummary;
  attention: FleetAttention;
}
export interface FleetBranch {
  /** empty when the folder is on no branch, or is not in a repository */
  branch: string;
  sessions: FleetSession[];
}
export interface FleetRepo {
  /** the repository's folder; empty for sessions outside any repository */
  repo: string;
  name: string;
  branches: FleetBranch[];
}
export interface Fleet {
  repos: FleetRepo[];
  total: number;
  input: number;
  active: number;
}

/** A session that says it is working but has reported nothing for this long has probably died: show it idle. */
export const FLEET_STALE_MS = 10 * 60_000;
/** Finished sessions stay on the fleet this long; older ones are in the session list. */
export const FLEET_RECENT_MS = 12 * 3_600_000;

const RANK: Record<FleetAttention, number> = { input: 0, active: 1, idle: 2 };

export function fleetAttention(s: SessionSummary, now: number): FleetAttention {
  if (s.status === "requires_action") return "input";
  if ((s.status === "running" || s.status === "starting") && now - s.updated < FLEET_STALE_MS) return "active";
  return "idle";
}

const urgent = (a: FleetSession, b: FleetSession) =>
  RANK[a.attention] - RANK[b.attention] || b.session.updated - a.session.updated;
const lead = <T>(list: T[]) => list[0] as T;

/** Groups the sessions worth watching now: every one that is working or waiting, and those that finished lately. */
export function buildFleet(list: readonly SessionSummary[], now: number): Fleet {
  const shown = list
    .map((session) => ({ session, attention: fleetAttention(session, now) }))
    // a finished session that never took a turn (opened and closed, or failed to start) has nothing to show
    .filter((f) => f.attention !== "idle" || (f.session.turns > 0 && now - f.session.updated < FLEET_RECENT_MS));

  const byRepo = new Map<string, Map<string, FleetSession[]>>();
  for (const f of shown) {
    const repo = f.session.repo ?? "";
    let branches = byRepo.get(repo);
    if (!branches) {
      branches = new Map();
      byRepo.set(repo, branches);
    }
    const branch = f.session.branch ?? "";
    const sessions = branches.get(branch);
    if (sessions) sessions.push(f);
    else branches.set(branch, [f]);
  }

  const repos = [...byRepo].map(([repo, branches]) => ({
    repo,
    name: repo ? (repo.split(/[\\/]/).filter(Boolean).pop() ?? repo) : "No repository",
    branches: [...branches]
      .map(([branch, sessions]) => ({ branch, sessions: sessions.sort(urgent) }))
      .sort((a, b) => urgent(lead(a.sessions), lead(b.sessions))),
  }));
  // the group with the most urgent session first, then the most recent
  repos.sort((a, b) => urgent(lead(lead(a.branches).sessions), lead(lead(b.branches).sessions)));

  return {
    repos,
    total: shown.length,
    input: shown.filter((f) => f.attention === "input").length,
    active: shown.filter((f) => f.attention === "active").length,
  };
}
