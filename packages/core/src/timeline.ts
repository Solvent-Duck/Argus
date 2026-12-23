// Folds an event list into a run's state, up to a point in time that only moves forward.
// Live runs append events as they arrive; recordings load whole and move to their end.

import type { AgentEvent } from "./events.ts";
import { normalizeTimes } from "./jsonl.ts";
import { apply, freshState, type RunState } from "./state.ts";

export class Timeline {
  events: AgentEvent[] = [];
  state: RunState = freshState();
  /** virtual time in ms */
  vt = 0;
  /** index of the next event to apply */
  applied = 0;
  /** bumps whenever `state` changes; cheap change detection for renderers */
  rev = 0;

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

  /** Moves the clock forward to `t`, applying events on the way. Returns true if state changed. */
  seek(t: number): boolean {
    const target = Math.max(this.vt, Math.min(this.total, t));
    const before = this.rev;
    this.vt = target;
    this.applyUntil(target);
    return this.rev !== before;
  }

  private reset(): void {
    this.state = freshState();
    this.applied = 0;
    this.vt = 0;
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
    }
    if (changed) this.rev++;
  }
}
