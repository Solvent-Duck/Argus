// Replay engine: a virtual clock over an event list.
// Seeking backwards restores the nearest checkpoint instead of replaying from zero,
// so scrubbing stays cheap on long runs. Live runs append events as they arrive.

import type { AgentEvent } from "./events.ts";
import { normalizeTimes } from "./jsonl.ts";
import { apply, freshState, type RunState } from "./state.ts";
import { describeTool } from "./tools.ts";
import { visualKindOfTool } from "./visual.ts";

const CHECKPOINT_EVERY = 64;

interface Checkpoint {
  applied: number;
  state: RunState;
}

export class Timeline {
  events: AgentEvent[] = [];
  state: RunState = freshState();
  /** virtual time in ms */
  vt = 0;
  /** index of the next event to apply */
  applied = 0;
  /** bumps whenever `state` changes; cheap change detection for renderers */
  rev = 0;
  private checkpoints: Checkpoint[] = [];

  get total(): number {
    return this.events.at(-1)?._t ?? 0;
  }

  load(list: AgentEvent[]): void {
    this.events = normalizeTimes(list);
    this.reset();
  }

  /** Appends a live event and applies everything up to it. Events already seen (by `seq`) are ignored. */
  append(ev: AgentEvent): boolean {
    const lastSeq = this.events.at(-1)?.seq;
    if (typeof ev.seq === "number" && typeof lastSeq === "number" && ev.seq <= lastSeq) return false;
    const last = this.total;
    this.events.push(typeof ev._t === "number" ? ev : { ...ev, _t: last });
    this.seek(this.total);
    return true;
  }

  clear(): void {
    this.events = [];
    this.reset();
  }

  /** Moves the clock to `t`, applying or rewinding events. Returns true if state changed. */
  seek(t: number): boolean {
    const target = Math.max(0, Math.min(this.total, t));
    const before = this.rev;
    if (target < this.vt) this.rewindTo(target);
    this.vt = target;
    this.applyUntil(target);
    return this.rev !== before;
  }

  /** Advances the clock by `dt` ms. Returns true if state changed. */
  advance(dt: number): boolean {
    return this.seek(this.vt + dt);
  }

  get atEnd(): boolean {
    return this.vt >= this.total;
  }

  private reset(): void {
    this.state = freshState();
    this.applied = 0;
    this.vt = 0;
    this.checkpoints = [];
    this.rev++;
  }

  private applyUntil(t: number): void {
    let changed = false;
    while (this.applied < this.events.length) {
      const ev = this.events[this.applied];
      if (!ev || (ev._t ?? 0) > t) break;
      apply(this.state, ev);
      this.applied++;
      changed = true;
      if (this.applied % CHECKPOINT_EVERY === 0 && !this.checkpoints.some((c) => c.applied === this.applied))
        this.checkpoints.push({ applied: this.applied, state: structuredClone(this.state) });
    }
    if (changed) this.rev++;
  }

  private rewindTo(t: number): void {
    // last checkpoint whose events all happened at or before t
    let cp: Checkpoint | undefined;
    for (const c of this.checkpoints) if ((this.events[c.applied - 1]?._t ?? 0) <= t) cp = c;
    this.state = cp ? structuredClone(cp.state) : freshState();
    this.applied = cp ? cp.applied : 0;
    this.rev++;
  }
}

/** Colour family for an event's tick on the timeline track, or null to omit it. */
export type TickKind = "query" | "source" | "choice" | "transform" | "effect" | "artifact" | "thought" | "control";
export function tickKind(ev: AgentEvent): TickKind | null {
  if (ev.type === "argus")
    return ev.subtype === "stance" ? "choice" : ev.subtype === "control_request" ? "control" : null;
  if (ev.type === "result") return "artifact";
  const content = (ev as { message?: { content?: unknown } }).message?.content;
  const b = Array.isArray(content)
    ? (content[0] as { type?: string; text?: string; name?: string } | undefined)
    : undefined;
  if (!b) return null;
  if (b.type === "thinking") return "thought";
  if (b.type === "text") return /\[\[axis:/.test(b.text ?? "") ? "choice" : "artifact";
  if (b.type === "tool_use") {
    if (visualKindOfTool(b.name ?? "")) return "artifact";
    const info = describeTool(b.name ?? "", {});
    if (info.role === "search") return "query";
    if (info.role === "read") return "source";
    if (info.kind === "effect") return "effect";
    if (info.kind === "question" || info.kind === "plan") return "control";
    return "transform";
  }
  return null;
}
