// Drives the workspace: playback clock, seeking, live appends. Owns the only WorkspaceTimeline.
// Every agent shares the clock; the canvas shows the selected agent (`store.agent`).

import {
  type AgentEvent,
  type BoardWidget,
  buildBoard,
  buildStages,
  cursorStatus,
  type Scene,
  SceneBuilder,
  type StageScene,
  THOUGHT_BUBBLE_MS,
  type Timeline,
  WorkspaceTimeline,
} from "@argus/core";
import { agentViewDefault, get, set, setView, type View } from "./store.ts";

export const workspace = new WorkspaceTimeline();
/** One builder per agent, so switching agents keeps each canvas's reused bands. */
const builders = new Map<string, SceneBuilder>();
const builderFor = (agent: string) => {
  let b = builders.get(agent);
  if (!b) {
    b = new SceneBuilder();
    builders.set(agent, b);
  }
  return b;
};

/** The timeline of the agent the canvas and chat composer are on. */
export const agentView = (): Timeline => workspace.peek(get().agent);

let raf = 0;
let lastFrame = 0;

function publish(animate: boolean): void {
  // keep the selection on an agent that exists
  const roster = workspace.roster;
  const agent = roster.some((a) => a.id === get().agent) ? get().agent : (roster[0]?.id ?? get().agent);
  set({ rev: workspace.rev, vt: workspace.vt, total: workspace.total, animate, agent });
}

export function load(
  events: AgentEvent[],
  { at = "end", autoplay = false }: { at?: "end" | "start"; autoplay?: boolean } = {},
): void {
  pause();
  workspace.load(events);
  builders.clear();
  workspace.seek(at === "end" ? workspace.total : 0);
  set({ follow: true, selected: null, highlight: null, seen: {}, agent: workspace.roster[0]?.id ?? get().agent });
  publish(false);
  if (autoplay) play();
}

/** Points the canvas at another agent in the workspace. */
export function selectAgent(agent: string): void {
  if (agent === get().agent) return;
  set({ agent, follow: true, selected: null, highlight: null });
  publish(false);
}

export function seek(t: number): void {
  if (get().mode === "live") return;
  workspace.seek(t);
  publish(false);
}

export function play(): void {
  if (get().mode === "live" || !workspace.events.length) return;
  if (workspace.atEnd) {
    workspace.seek(0);
    publish(false);
  }
  set({ playing: true, follow: true });
  lastFrame = performance.now();
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(frame);
}

export function pause(): void {
  cancelAnimationFrame(raf);
  if (get().playing) set({ playing: false });
}

export const togglePlay = () => (get().playing ? pause() : play());

function frame(now: number): void {
  if (!get().playing) return;
  const dt = now - lastFrame;
  lastFrame = now;
  const before = bubbleOpen();
  const wasIdle = cursorIdle();
  const changed = workspace.advance(dt * get().speed);
  // thought bubbles collapse, and cursors go idle, on a timer rather than an event
  if (changed || before !== bubbleOpen() || wasIdle !== cursorIdle()) publish(true);
  else set({ vt: workspace.vt });
  if (workspace.atEnd) {
    set({ playing: false });
    publish(true);
    return;
  }
  raf = requestAnimationFrame(frame);
}

const cursorIdle = (): boolean => cursorStatus(agentView().state, workspace.vt) === "idle";

function bubbleOpen(): boolean {
  const th = agentView().state.thoughts.at(-1);
  return !!th && workspace.vt - th.t < THOUGHT_BUBBLE_MS;
}

// ---------- live ----------

let pending: AgentEvent[] = [];
let flushQueued = false;

export function goLive(): void {
  pause();
  pending = [];
  workspace.clear();
  builders.clear();
  set({ mode: "live", follow: true, selected: null, highlight: null, seen: {}, runId: "live" });
  publish(false);
}

export function goReplay(): void {
  if (get().mode === "live") set({ mode: "replay" });
}

/** Appends live events, batched per frame. A large batch (catching up after attach) snaps instead of animating. */
export function appendLive(ev: AgentEvent): void {
  pending.push(ev);
  if (flushQueued) return;
  flushQueued = true;
  requestAnimationFrame(() => {
    flushQueued = false;
    const batch = pending;
    pending = [];
    let changed = false;
    for (const e of batch) changed = workspace.append(e) || changed;
    if (changed) publish(batch.length <= 4);
  });
}

// ---------- scene cache ----------

let cache: {
  rev: number;
  agent: string;
  bubble: boolean;
  idle: boolean;
  frames: ReadonlyMap<string, boolean>;
  scene: Scene;
} | null = null;

/**
 * The selected agent's scene. Rebuilt only when the run, the agent or a frame's state changes, a bubble expires,
 * or the cursor goes idle during playback.
 */
export function currentScene(): Scene {
  const { agent, frames } = get();
  const bubble = bubbleOpen();
  const rev = workspace.rev;
  const tl = agentView();
  const idle = cursorStatus(tl.state, workspace.vt) === "idle";
  if (
    !cache ||
    cache.rev !== rev ||
    cache.agent !== agent ||
    cache.bubble !== bubble ||
    cache.idle !== idle ||
    cache.frames !== frames
  ) {
    const scene = builderFor(agent).build(tl.state, workspace.vt, { frames, actor: agent });
    cache = { rev, agent, bubble, idle, frames, scene };
  }
  return cache.scene;
}

/** Expands or collapses a sub-agent frame. */
export function setFrame(id: string, expanded: boolean): void {
  const frames = new Map(get().frames);
  frames.set(id, expanded);
  set({ frames });
}

let stageCache: { rev: number; agent: string; second: number; stages: StageScene } | null = null;

/** The selected agent's steps for the Glance view. Rebuilt when the run or agent changes, and once a second for fading thoughts. */
export function currentStages(): StageScene {
  const agent = get().agent;
  const rev = workspace.rev;
  const second = Math.floor(workspace.vt / 1000);
  if (!stageCache || stageCache.rev !== rev || stageCache.agent !== agent || stageCache.second !== second)
    stageCache = { rev, agent, second, stages: buildStages(agentView().state, workspace.vt) };
  return stageCache.stages;
}

// ---------- board ----------

let boardCache: { rev: number; second: number; seen: Readonly<Record<string, number>>; widgets: BoardWidget[] } | null =
  null;

/** Every agent's widget for the Board. Rebuilt when the run or what you have seen changes, and once a second. */
export function currentBoard(): BoardWidget[] {
  const rev = workspace.rev;
  const second = Math.floor(workspace.vt / 1000);
  const seen = get().seen;
  if (!boardCache || boardCache.rev !== rev || boardCache.second !== second || boardCache.seen !== seen) {
    const agents = workspace.roster.map((profile) => ({ profile, state: workspace.peek(profile.id).state }));
    boardCache = { rev, second, seen, widgets: buildBoard(agents, workspace.vt, seen) };
  }
  return boardCache.widgets;
}

/** Records that you have looked at the agent's work up to now, so the board stops asking you to review it. */
export function markSeen(agent: string): void {
  const seen = get().seen;
  if ((seen[agent] ?? -1) >= workspace.vt) return;
  set({ seen: { ...seen, [agent]: workspace.vt } });
}

/** The view the board returns you to when you open an agent. */
let lastAgentView: View | null = null;

export function rememberAgentView(view: View): void {
  if (view !== "board") lastAgentView = view;
}

/** Opens one agent from the board, in the canvas (or Glance, if that is how you were looking at agents). */
export function openAgent(agent: string): void {
  selectAgent(agent);
  setView(lastAgentView ?? agentViewDefault());
  markSeen(agent);
}
