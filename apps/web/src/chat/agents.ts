// Who is in the session, from the chat panel's point of view: the live roster, a recording's roster, or the
// draft team the next session will start with.

import type { AgentProfile, PermissionModeName, SessionStatus } from "@argus/core";
import { DEFAULT_PROFILE } from "@argus/core";
import { workspace } from "../engine/player.ts";
import { set, useApp } from "../engine/store.ts";

const DRAFT_KEY = "argus.team";

export function loadDraft(): AgentProfile[] {
  try {
    const v = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null") as AgentProfile[] | null;
    if (Array.isArray(v) && v.length && v.every((a) => a && typeof a.id === "string" && typeof a.name === "string"))
      return v;
  } catch {
    /* fall through */
  }
  return [{ ...DEFAULT_PROFILE }];
}

export function saveDraft(team: AgentProfile[]): void {
  set({ draft: team });
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(team));
  } catch {
    /* the team still applies for this page */
  }
}

export type RosterMode = "live" | "draft" | "recorded";

/**
 * The agents the chat panel shows. Live sessions show their roster; a recording with several agents shows its
 * roster (read-only); otherwise the draft team for the next session, which you can edit.
 */
export function useRoster(): { mode: RosterMode; agents: AgentProfile[]; sessionId: string | null } {
  useApp((s) => s.rev);
  const mode = useApp((s) => s.mode);
  const session = useApp((s) => s.session);
  const draft = useApp((s) => s.draft);
  const bridge = useApp((s) => s.bridge);
  if (mode === "live" && session && session.status !== "closed")
    return { mode: "live", agents: workspace.roster, sessionId: session.id };
  if (workspace.roster.length > 1 || !bridge) return { mode: "recorded", agents: workspace.roster, sessionId: null };
  return { mode: "draft", agents: draft, sessionId: null };
}

/** An agent's live status and how many answers it is waiting on. */
export function agentStatus(id: string): { status: SessionStatus | null; waiting: number } {
  const S = workspace.peek(id).state;
  let waiting = 0;
  for (const c of S.controls.values()) if (c.status === "pending") waiting++;
  return { status: S.session?.status ?? null, waiting };
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("") || "?";

export const agentName = (id: string, agents: AgentProfile[] = workspace.roster) =>
  agents.find((a) => a.id === id)?.name ?? id;

/** The agent an agent meant by a name or id it wrote (consult_agent takes either), as the bridge resolves it. */
export function resolveAgent(nameOrId: string, agents: AgentProfile[] = workspace.roster): AgentProfile | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "");
  return agents.find((a) => norm(a.id) === norm(nameOrId) || norm(a.name) === norm(nameOrId));
}

/** Whether an agent runs on another provider than Claude: its models are its own, and it has no effort or auto mode. */
export const isElsewhere = (a: Pick<AgentProfile, "provider"> | undefined): boolean =>
  !!a?.provider && a.provider !== "claude";
/** The permission modes an agent can be given. "Auto" is Claude Code's own judgement, which others do not have. */
export const modesFor = (a: Pick<AgentProfile, "provider"> | undefined) =>
  isElsewhere(a) ? MODES.filter((m) => m.value !== "auto") : MODES;

export const MODES: { value: PermissionModeName; label: string; hint: string }[] = [
  { value: "default", label: "Ask before acting", hint: "It asks before anything beyond searching and reading" },
  { value: "acceptEdits", label: "Accept edits", hint: "File edits go ahead; other actions still ask" },
  { value: "plan", label: "Plan first", hint: "It researches and proposes a plan for you to approve" },
  { value: "auto", label: "Auto", hint: "Claude decides what needs asking" },
];
