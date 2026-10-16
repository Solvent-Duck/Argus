// An actor's cursor on the canvas: a pointer in its colour, labelled with its name and what it is doing.
// It hops between nodes with a CSS transform transition, fades when idle and pulses while waiting on you.

import { CURSOR_IDLE_MS, type SceneCursor } from "@argus/core";
import { type CSSProperties, useEffect, useState } from "react";
import { useApp } from "../engine/store.ts";

export function Cursor({ c, name, color, dim }: { c: SceneCursor; name: string; color: string; dim?: boolean }) {
  const live = useApp((s) => s.mode === "live");
  // Live, the clock stops at the latest event, so a quiet agent goes idle on a wall-clock timer instead.
  const [stale, setStale] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: any new event (a new `since`) restarts the timer
  useEffect(() => {
    setStale(false);
    if (!live || c.status !== "working") return;
    const timer = setTimeout(() => setStale(true), CURSOR_IDLE_MS);
    return () => clearTimeout(timer);
  }, [live, c.status, c.since]);
  const status = stale ? "idle" : c.status;

  return (
    <div
      className={`node cursor${dim ? " dim" : ""}`}
      data-actor={c.actor}
      data-status={status}
      style={
        {
          transform: `translate(${c.x}px,${c.y}px)`,
          opacity: c.visible ? undefined : 0,
          "--cursor": color,
        } as CSSProperties
      }
      aria-hidden="true"
    >
      <svg width="16" height="18" viewBox="0 0 16 18" aria-hidden="true">
        <path
          d="M1 1 L1 15 L5 11.3 L8 17 L10.6 15.8 L7.8 10.2 L13 10 Z"
          fill="var(--cursor)"
          stroke="var(--card)"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      </svg>
      <span className="who">
        <b>{name}</b>
        {c.verb && <span className="verb">{c.verb}</span>}
      </span>
    </div>
  );
}
