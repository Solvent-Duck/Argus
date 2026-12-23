// App state. The run itself lives in the Timeline (see player.ts); React subscribes to `rev`
// and re-derives the scene, so clock ticks alone re-render little.

import { type AgentProfile, DEFAULT_AGENT, DEFAULT_PROFILE, type SceneOptions, type SessionStatus } from "@argus/core";
import { create } from "zustand";

export type Mode = "recorded" | "live";
export type Theme = "system" | "light" | "dark";
/**
 * "board" is home: every agent at once, as widgets, each opening into its own work. The rest are ways to look at
 * that work: "canvas" one agent's whole run; "team" every agent's on one canvas; "glance" one agent a step at a time.
 * "fleet" is every session at once, whoever started it, by repository and branch; a session opens from it into the
 * same views.
 */
export type View = "board" | "fleet" | AgentView;
export type AgentView = "canvas" | "team" | "glance";

export interface RunOption {
  value: string;
  label: string;
}
export interface BridgeInfo {
  ok: boolean;
  runtime: "sdk" | "fake";
  stance: boolean;
  stanceModel: string;
  permissionMode: string;
}
/** The live session the UI is attached to, and its status from the bridge. */
export interface LiveSession {
  id: string;
  status: SessionStatus;
}

/** The session that started the one on the canvas, and those it started, on its clock. */
export type SessionLinks = Pick<SceneOptions, "startedBy" | "started">;

export type Look = { repo: string } & ({ sha: string } | { branch: string } | { ticket: string });

export interface AppState {
  /** bumps when the run state changes */
  rev: number;
  /** the agent the canvas shows and the composer addresses */
  agent: string;
  /** whether the latest change should animate (live) or snap (load) */
  animate: boolean;
  vt: number;
  mode: Mode;
  runs: RunOption[];
  runId: string;
  bridge: BridgeInfo | null;
  session: LiveSession | null;
  /** camera follows the work until the user pans or zooms */
  follow: boolean;
  /** while following, frame the active work (zoomed in a little) instead of the whole run */
  focus: boolean;
  /** source URLs lit up across canvas and chat */
  highlight: ReadonlySet<string> | null;
  selected: string | null;
  /** sub-agent frames the user expanded (true) or collapsed (false), by node id */
  frames: ReadonlyMap<string, boolean>;
  legendOpen: boolean;
  theme: Theme;
  notice: string | null;
  /** the answer as it types: the live-only `argus/partial` text of the agent's streaming model call */
  partial: { agent: string; message: string; text: string } | null;
  /** the session list is open */
  sessionsOpen: boolean;
  /** files dropped on the page (not a recording), for the composer to attach */
  incomingFiles: File[] | null;
  /** the team the next session starts with */
  draft: AgentProfile[];
  /** the agent whose card is open in the chat panel */
  expandedAgent: string | null;
  view: View;
  /** a past step the Glance view is showing instead of the live one */
  glancePinned: string | null;
  /** on phones the chat is a bottom sheet: collapsed to a peek and the composer, or open over the view */
  sheetOpen: boolean;
  /** when you last looked at each agent's work (run time); newer answers wait on the board for review */
  seen: Readonly<Record<string, number>>;
  /** team canvas: the agent the camera follows (with Focus), the one shown alone, and those left off */
  followAgent: string | null;
  solo: string | null;
  hidden: ReadonlySet<string>;
  /** bumps when the bridge says some session's summary changed, so the fleet reads the list again */
  fleetRev: number;
  /** a session started outside Argus that the page is following, read-only */
  watching: string | null;
  /** the session looked into from the fleet, beside it */
  peek: string | null;
  /** or the commit or branch looked into, and the repository it is in (its key on the fleet) */
  look: Look | null;
  /** the repository the fleet is showing on its own, by key */
  repo: string | null;
  /** the panel shows the navigator (true) or the chat (false); null leaves it to the view */
  nav: boolean | null;
  /** addresses the fleet's canvas is to bring out, unfolding what they are in, until you move it yourself */
  going: readonly string[];
  /** addresses lit up on the fleet */
  lit: readonly string[];
  links: SessionLinks;
  /** a card to bring into view; a new object each time, so going to the same one again moves there again */
  reveal: { id: string } | null;
}

const storedTheme = (): Theme => {
  try {
    const t = localStorage.getItem("argus.theme");
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
};

export const useApp = create<AppState>(() => ({
  rev: 0,
  agent: DEFAULT_AGENT,
  animate: false,
  vt: 0,
  mode: "recorded",
  runs: [],
  runId: "",
  bridge: null,
  session: null,
  follow: true,
  focus: storedFocus(),
  highlight: null,
  selected: null,
  frames: new Map(),
  legendOpen: true,
  theme: storedTheme(),
  notice: null,
  partial: null,
  sessionsOpen: false,
  incomingFiles: null,
  draft: [{ ...DEFAULT_PROFILE }],
  expandedAgent: null,
  view: viewFromUrl(),
  glancePinned: null,
  sheetOpen: false,
  seen: {},
  followAgent: null,
  solo: null,
  hidden: new Set(),
  fleetRev: 0,
  watching: null,
  peek: null,
  look: null,
  repo: repoFromUrl(),
  nav: null,
  going: [],
  lit: [],
  links: {},
  reveal: null,
}));

export const set = useApp.setState;

function isAgentView(v: unknown): v is AgentView {
  return v === "canvas" || v === "team" || v === "glance";
}

/** Home (the Board), unless the address names a way of looking at an agent's work (`#canvas`, `#glance`, `#team`). */
function viewFromUrl(): View {
  const hash = typeof location === "object" ? (location.hash.slice(1).split("/")[0] ?? "") : "";
  return isAgentView(hash) || hash === "fleet" ? hash : "board";
}

/** The repository in the address (`#fleet/owner%2Fname`). */
function repoFromUrl(): string | null {
  const at = typeof location === "object" ? /^#fleet\/(.+)$/.exec(location.hash)?.[1] : undefined;
  try {
    return at ? decodeURIComponent(at) : null;
  } catch {
    return null;
  }
}

/** Shows one repository on its own, or all of them. A step in the browser's history, so Back goes up again. */
export function openRepo(key: string | null): void {
  if (key === get().repo) return;
  set({ repo: key, peek: null, look: null, going: [], lit: [] });
  history.pushState(history.state, "", key ? `#fleet/${encodeURIComponent(key)}` : "#fleet");
}

/** Looks into a session, a commit or a branch beside the fleet; one at a time. */
export const lookInto = (what: { session: string } | Look | null): void =>
  set({ going: [], ...(what && "session" in what ? { peek: what.session, look: null } : { peek: null, look: what }) });

/** How you last looked at an agent's work, or Glance on small and touch screens. */
export function preferredAgentView(): AgentView {
  try {
    const v = localStorage.getItem("argus.view");
    if (isAgentView(v)) return v;
  } catch {
    /* fall through to the screen's default */
  }
  return typeof matchMedia === "function" && matchMedia("(max-width: 820px), (pointer: coarse)").matches
    ? "glance"
    : "canvas";
}

/**
 * Switches views. Going between home and an agent's work is a step in the browser's history, so Back returns to
 * the Board; switching between ways of looking at the work replaces it.
 */
export function setView(view: View): void {
  const from = get().view;
  set({ view, glancePinned: null, going: [], ...(view === "fleet" ? { repo: null, lit: [] } : {}) });
  if (isAgentView(view)) {
    try {
      localStorage.setItem("argus.view", view);
    } catch {
      /* still applies for this visit */
    }
  }
  if (typeof history !== "object" || view === from) return;
  const url = view === "board" ? location.pathname + location.search : `#${view}`;
  if (view === "board" && history.state?.argusFromBoard && !location.hash.includes("/")) history.back();
  else if (from === "board") history.pushState({ argusFromBoard: true }, "", url);
  // leaving the fleet for a session's work is a step too, so Back returns to the fleet
  else if (from === "fleet") history.pushState({}, "", url);
  else history.replaceState(history.state, "", url);
}

if (typeof window === "object")
  window.addEventListener("popstate", () => set({ view: viewFromUrl(), repo: repoFromUrl(), glancePinned: null }));

function storedFocus(): boolean {
  try {
    return localStorage.getItem("argus.focus") === "1";
  } catch {
    return false;
  }
}

/** Follows the work, framing either the whole run or just the active part; remembered across visits. */
export function setFollow(focus: boolean): void {
  set({ follow: true, focus, followAgent: null });
  try {
    localStorage.setItem("argus.focus", focus ? "1" : "0");
  } catch {
    /* still applies for this visit */
  }
}
export const get = useApp.getState;

export function setHighlight(urls: readonly string[] | null): void {
  const next = urls?.length ? new Set(urls) : null;
  const cur = get().highlight;
  if (!next && !cur) return;
  if (next && cur && next.size === cur.size && [...next].every((u) => cur.has(u))) return;
  set({ highlight: next });
}

export function setTheme(theme: Theme): void {
  set({ theme });
  try {
    if (theme === "system") localStorage.removeItem("argus.theme");
    else localStorage.setItem("argus.theme", theme);
  } catch {
    /* storage unavailable: theme still applies for this session */
  }
}

export function addRun(opt: RunOption, select = false): void {
  const runs = get().runs.some((r) => r.value === opt.value) ? get().runs : [...get().runs, opt];
  set(select ? { runs, runId: opt.value } : { runs });
}

// ---------- team canvas ----------

/** Frames one agent's active work on the team canvas and keeps following it. */
export function followAgent(agent: string): void {
  set({ follow: true, focus: true, followAgent: agent, agent });
}

/** Shows one agent's territory at full strength and dims the rest; again to show everyone. */
export function toggleSolo(agent: string): void {
  set({ solo: get().solo === agent ? null : agent });
}

/** Leaves an agent off the team canvas until `showAllAgents`. */
export function hideAgent(agent: string): void {
  const { hidden, solo, followAgent: followed } = get();
  set({
    hidden: new Set([...hidden, agent]),
    solo: solo === agent ? null : solo,
    followAgent: followed === agent ? null : followed,
  });
}

export function showAllAgents(): void {
  set({ hidden: new Set() });
}
