// App state. The run itself lives in the Timeline (see player.ts); React subscribes to `rev`
// and re-derives the scene, so clock ticks alone re-render little.

import {
  type AgentProfile,
  DEFAULT_AGENT,
  DEFAULT_PROFILE,
  type SceneOptions,
  type SessionDigest,
  type SessionStatus,
} from "@argus/core";
import { create } from "zustand";
import { arrive } from "./levels.ts";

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
  /** the repositories that may report off this machine; none is local only. Missing from an older bridge */
  shares?: string[];
  /** whether tickets are read from Linear */
  linear?: boolean;
}
/** The live session the UI is attached to, and its status from the bridge. */
export interface LiveSession {
  id: string;
  status: SessionStatus;
}

/** The session that started the one on the canvas, and those it started, on its clock. */
export type SessionLinks = Pick<SceneOptions, "startedBy" | "started">;

export type Look = { repo: string } & ({ sha: string } | { branch: string } | { ticket: string } | { file: string });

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
  /** what the watched session waits for someone to allow or answer */
  asks: SessionDigest["waiting"];
  /** the session looked into from the fleet, beside it */
  peek: string | null;
  /** or the commit or branch looked into, and the repository it is in (its key on the fleet) */
  look: Look | null;
  /** the repository the fleet is showing on its own, by key */
  repo: string | null;
  /** in it, the branch whose agents are shown (`ALL_AGENTS`: every one's); null for its git tree */
  agents: string | null;
  /** what is unfolded on the fleet's canvases, by key; kept as you go in and out */
  unfolded: ReadonlySet<string>;
  /** the panel shows the navigator (true) or the chat (false); null leaves it to the view */
  nav: boolean | null;
  /** addresses the fleet's canvas is to bring out, unfolding what they are in, until you move it yourself */
  going: readonly string[];
  /** addresses lit up on the fleet */
  lit: readonly string[];
  /** the agent whose files and tickets the fleet goes to as it works on them; "any": whoever is at work */
  following: string | null;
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
  legendOpen: false,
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
  asks: [],
  peek: null,
  look: null,
  ...repoFromUrl(),
  unfolded: new Set(),
  nav: null,
  going: [],
  lit: [],
  following: storedFollowing(),
  links: {},
  reveal: null,
}));

export const set = useApp.setState;

function isAgentView(v: unknown): v is AgentView {
  return v === "canvas" || v === "team" || v === "glance";
}

/** The fleet, from the top, unless the address names the Board or a way of looking at an agent's work (`#canvas`). */
function viewFromUrl(): View {
  const hash = typeof location === "object" ? (location.hash.slice(1).split("/")[0] ?? "") : "";
  return isAgentView(hash) || hash === "board" ? hash : "fleet";
}

/** Every agent in a repository, whatever branch it is on. No branch can have this name. */
export const ALL_AGENTS = "*";

/** The repository in the address, and whose agents: `#fleet/owner%2Fname`, then `/agents` or `/agents/<branch>`. */
function repoFromUrl(): { repo: string | null; agents: string | null } {
  const at = typeof location === "object" ? /^#fleet\/([^/]*)(\/agents(?:\/(.+))?)?$/.exec(location.hash) : null;
  try {
    const branch = at?.[3] ? decodeURIComponent(at[3]) : ALL_AGENTS;
    return { repo: at ? decodeURIComponent(at[1] ?? "") : null, agents: at?.[2] ? branch : null };
  } catch {
    return { repo: null, agents: null };
  }
}

/** The session an agent's canvas is showing, if it is one the fleet knows. */
export const sessionShown = (s: AppState): string | undefined =>
  s.session?.id ?? s.watching ?? /^rec:(.+)\.jsonl$/.exec(s.runId)?.[1];

/** How far in you are: the Board is not on the way. */
const depth = (s: AppState): number =>
  s.view === "board" ? 0 : s.view !== "fleet" ? 4 : s.agents ? 3 : s.repo !== null ? 2 : 1;

/** Goes to another level, and tells the canvas that appears there where you came from. */
function move(to: Partial<AppState>): void {
  const was = get();
  set({ glancePinned: null, ...to });
  const [a, b] = [depth(was), depth(get())];
  if (!a || !b || a === b) return;
  const branch = was.agents && was.agents !== ALL_AGENTS ? was.agents : undefined;
  const from = { session: a === 4 ? sessionShown(was) : undefined, repo: was.repo ?? undefined, branch };
  arrive(b > a ? { way: "in" } : { way: "out", from });
}

/**
 * Shows all repositories, one of them as its git tree, or the agents in it. A step in the browser's history, so Back
 * undoes it.
 */
export function openRepo(key: string | null, agents: string | null = null): void {
  const was = get();
  if (was.view === "fleet" && key === was.repo && agents === was.agents) return;
  move({ view: "fleet", repo: key, agents, peek: null, look: null, going: [], lit: [] });
  const branch = agents && agents !== ALL_AGENTS ? `/${encodeURIComponent(agents)}` : "";
  const url = key !== null ? `#fleet/${encodeURIComponent(key)}${agents ? `/agents${branch}` : ""}` : "#fleet";
  history.pushState(null, "", url);
}

/** Opens or folds something where it is; by hand, so what was being gone to no longer unfolds it. */
export function toggleOpen(key: string): void {
  const next = new Set(get().unfolded);
  if (!next.delete(key)) next.add(key);
  set({ going: [], unfolded: next });
}

function storedFollowing(): string | null {
  try {
    return localStorage.getItem("argus.following") === "0" ? null : "any";
  } catch {
    return "any";
  }
}

/** Follows whoever is at work from here on, or stops; remembered across visits. */
export function setFollowing(on: boolean): void {
  set({ following: on ? "any" : null });
  try {
    localStorage.setItem("argus.following", on ? "1" : "0");
  } catch {
    /* still applies for this visit */
  }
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
 * Switches views. Going to another level, or to the Board, is a step in the browser's history; switching between ways of
 * looking at one agent's work replaces it.
 */
export function setView(view: View): void {
  const from = get().view;
  if (view === "fleet") {
    openRepo(null);
    return;
  }
  move({ view, going: [] });
  if (isAgentView(view)) {
    try {
      localStorage.setItem("argus.view", view);
    } catch {
      /* still applies for this visit */
    }
  }
  if (typeof history !== "object" || view === from) return;
  if (isAgentView(view) && isAgentView(from)) history.replaceState(null, "", `#${view}`);
  else history.pushState(null, "", `#${view}`);
}

if (typeof window === "object")
  window.addEventListener("popstate", () => move({ view: viewFromUrl(), ...repoFromUrl(), peek: null, look: null }));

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
