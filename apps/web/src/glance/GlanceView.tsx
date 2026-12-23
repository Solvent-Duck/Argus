// The Glance view: the run one step at a time, an alternative to the canvas for a quick read or a phone.
// It follows the live step; tapping a past dot (or ←/→, or a swipe) looks back, and Live returns.

import type { StageScene } from "@argus/core";
import { useEffect, useRef, useState } from "react";
import { ThemeButton } from "../canvas/CanvasControls.tsx";
import { isTyping } from "../canvas/camera.ts";
import { currentStages, workspace } from "../engine/player.ts";
import { get, set, useApp } from "../engine/store.ts";
import { Path } from "../fleet/Path.tsx";
import { StageCard } from "./StageCard.tsx";
import { ViewToggle } from "./ViewToggle.tsx";

export function GlanceView() {
  useApp((s) => s.rev);
  useApp((s) => s.agent);
  // whole seconds are enough for elapsed times and fading thoughts
  const second = useApp((s) => Math.floor(s.vt / 1000));
  const pinned = useApp((s) => s.glancePinned);
  const sc = currentStages();
  const animate = useApp((s) => s.animate);
  const live = useDwell(sc.current, animate);
  const shownId = pinned && sc.byId.has(pinned) ? pinned : live && sc.byId.has(live) ? live : sc.current;
  const shown = shownId ? sc.byId.get(shownId) : undefined;
  const turn = shown ? sc.turns.find((t) => t.turn === shown.turn) : sc.turns.at(-1);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const swipe = useRef<{ x: number; y: number } | null>(null);

  return (
    <section
      id="glance"
      aria-label="Glance: the run one step at a time"
      onPointerDown={(e) => {
        // a row of visuals swipes on its own; don't also change the step
        const own = (e.target as Element).closest("[data-own-swipe]");
        if (e.pointerType !== "mouse" && !own) swipe.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={(e) => {
        const s = swipe.current;
        swipe.current = null;
        if (!s) return;
        const dx = e.clientX - s.x;
        if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(e.clientY - s.y)) step(dx < 0 ? 1 : -1);
      }}
    >
      <div className="glance-top">
        <Path />
        <Rail sc={sc} shownId={shownId} />
        <div className="glance-actions">
          {pinned && (
            <button className="chipbtn live-pill" type="button" onClick={() => set({ glancePinned: null })}>
              {sc.turns.at(-1)?.done ? "Latest" : "Live"}
            </button>
          )}
          <ViewToggle />
          <ThemeButton />
        </div>
      </div>
      <div className="glance-stage">
        {turn?.prompt && (
          <p className="glance-prompt">
            {sc.turns.length > 1 && <span className="glance-turn">Turn {turn.turn}</span>}
            {turn.prompt}
          </p>
        )}
        {shown ? (
          // keyed by step, so each step enters on its own
          <StageCard key={shown.id} stage={shown} vt={second * 1000} />
        ) : (
          <div className="stage empty">
            <p className="stage-title">{workspace.total ? "Getting started" : "Nothing to show yet"}</p>
            <p className="stage-sub">Each step the agent takes will appear here, one at a time.</p>
          </div>
        )}
      </div>
    </section>
  );
}

function Rail({ sc, shownId }: { sc: StageScene; shownId: string | null }) {
  if (!sc.stages.length) return <div className="glance-rail" />;
  return (
    <nav className="glance-rail" aria-label="Steps">
      {sc.turns.map((t) => (
        <ol key={t.turn} className="rail-turn" aria-label={`Turn ${t.turn}`}>
          {t.stageIds.map((id) => {
            const s = sc.byId.get(id);
            if (!s) return null;
            return (
              <li key={id}>
                <button
                  type="button"
                  className={`rail-dot ${s.kind} ${s.status}`}
                  aria-current={id === shownId ? "step" : undefined}
                  aria-label={s.title}
                  title={s.title}
                  onClick={() => set({ glancePinned: id === sc.current ? null : id })}
                />
              </li>
            );
          })}
        </ol>
      ))}
    </nav>
  );
}

/** Shortest time a live step stays on screen, so quick steps can be read as they pass. */
const MIN_STEP_MS = 1000;

/** Follows the live step, but holds each one for at least MIN_STEP_MS while live. Loading a run switches at once. */
function useDwell(id: string | null, animate: boolean): string | null {
  const [shown, setShown] = useState(id);
  const since = useRef(performance.now());
  useEffect(() => {
    if (id === shown) return;
    const show = () => {
      setShown(id);
      since.current = performance.now();
    };
    const wait = MIN_STEP_MS - (performance.now() - since.current);
    if (!animate || shown === null || wait <= 0) return show();
    const timer = setTimeout(show, wait);
    return () => clearTimeout(timer);
  }, [id, shown, animate]);
  return shown;
}

/** Moves the shown step back or forward; reaching the live step follows it again. */
function step(by: number): void {
  const sc = currentStages();
  const ids = sc.stages.map((s) => s.id);
  const from = ids.indexOf(get().glancePinned ?? sc.current ?? "");
  const next = ids[Math.max(0, Math.min(ids.length - 1, from + by))];
  if (!next) return;
  set({ glancePinned: next === sc.current ? null : next });
}
