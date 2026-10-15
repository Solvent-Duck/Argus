// Drives the Timeline: playback clock, seeking, live appends. Owns the only Timeline instance.

import { type AgentEvent, type Scene, SceneBuilder, THOUGHT_BUBBLE_MS, Timeline } from "@argus/core";
import { get, set } from "./store.ts";

export const timeline = new Timeline();
/** Reuses unchanged turn bands between builds, so their nodes keep identity and skip re-rendering. */
const builder = new SceneBuilder();

let raf = 0;
let lastFrame = 0;

function publish(animate: boolean): void {
  set({ rev: timeline.rev, vt: timeline.vt, total: timeline.total, animate });
}

export function load(
  events: AgentEvent[],
  { at = "end", autoplay = false }: { at?: "end" | "start"; autoplay?: boolean } = {},
): void {
  pause();
  timeline.load(events);
  builder.reset();
  timeline.seek(at === "end" ? timeline.total : 0);
  set({ follow: true, selected: null, highlight: null });
  publish(false);
  if (autoplay) play();
}

export function seek(t: number): void {
  if (get().mode === "live") return;
  timeline.seek(t);
  publish(false);
}

export function play(): void {
  if (get().mode === "live" || !timeline.events.length) return;
  if (timeline.atEnd) {
    timeline.seek(0);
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
  const before = bubbleOpen(timeline.vt);
  const changed = timeline.advance(dt * get().speed);
  // thought bubbles collapse on a timer, not on an event
  if (changed || before !== bubbleOpen(timeline.vt)) publish(true);
  else set({ vt: timeline.vt });
  if (timeline.atEnd) {
    set({ playing: false });
    publish(true);
    return;
  }
  raf = requestAnimationFrame(frame);
}

function bubbleOpen(vt: number): boolean {
  const th = timeline.state.thoughts.at(-1);
  return !!th && vt - th.t < THOUGHT_BUBBLE_MS;
}

// ---------- live ----------

let pending: AgentEvent[] = [];
let flushQueued = false;

export function goLive(): void {
  pause();
  pending = [];
  timeline.clear();
  builder.reset();
  set({ mode: "live", follow: true, selected: null, highlight: null, runId: "live" });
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
    for (const e of batch) changed = timeline.append(e) || changed;
    if (changed) publish(batch.length <= 4);
  });
}

// ---------- scene cache ----------

let cache: { rev: number; bubble: boolean; scene: Scene } | null = null;

/** The scene for the current state. Rebuilt only when the run changes or a thought bubble expires. */
export function currentScene(): Scene {
  const bubble = bubbleOpen(timeline.vt);
  if (!cache || cache.rev !== timeline.rev || cache.bubble !== bubble)
    cache = { rev: timeline.rev, bubble, scene: builder.build(timeline.state, timeline.vt) };
  return cache.scene;
}
