import { tickKind } from "@argus/core";
import { type KeyboardEvent, type PointerEvent, useMemo, useRef } from "react";
import { Glyph, KIND_COLOR } from "../canvas/glyphs.tsx";
import { goReplay, pause, seek, togglePlay, workspace } from "../engine/player.ts";
import { selectRun } from "../engine/runs.ts";
import { set, useApp } from "../engine/store.ts";

export function Strip() {
  const vt = useApp((s) => s.vt);
  const total = useApp((s) => s.total);
  const rev = useApp((s) => s.rev);
  const playing = useApp((s) => s.playing);
  const speed = useApp((s) => s.speed);
  const mode = useApp((s) => s.mode);
  const runs = useApp((s) => s.runs);
  const runId = useApp((s) => s.runId);
  const trackRef = useRef<HTMLDivElement>(null);

  // ticks change only when events are added; rev covers that
  // biome-ignore lint/correctness/useExhaustiveDependencies: rev signals new events
  const ticks = useMemo(
    () =>
      workspace.events.flatMap((ev, i) => {
        const k = tickKind(ev);
        return k ? [{ i, left: total ? ((ev._t ?? 0) / total) * 100 : 0, color: KIND_COLOR[k] }] : [];
      }),
    [rev, total],
  );

  const pct = total ? (vt / total) * 100 : 0;
  const live = mode === "live";

  const seekTo = (clientX: number) => {
    const r = trackRef.current?.getBoundingClientRect();
    if (r?.width) seek(((clientX - r.left) / r.width) * total);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (live) goReplay();
    pause();
    set({ follow: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    seekTo(e.clientX);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) seekTo(e.clientX);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 5000 : 1000;
    if (e.key === "ArrowRight") seek(vt + step);
    else if (e.key === "ArrowLeft") seek(vt - step);
    else if (e.key === "Home") seek(0);
    else if (e.key === "End") seek(total);
    else return;
    e.preventDefault();
  };

  return (
    <div id="strip">
      <div className="striprow">
        <button
          id="play"
          type="button"
          onClick={togglePlay}
          disabled={live}
          aria-label={playing ? "Pause (K)" : "Play (K)"}
          title={playing ? "Pause (K)" : "Play (K)"}
        >
          <Glyph name={playing ? "pause" : "play"} />
        </button>
        <span id="clock">
          {(vt / 1000).toFixed(1)}s / {(total / 1000).toFixed(1)}s
        </span>
        <div
          id="track"
          ref={trackRef}
          role="slider"
          aria-label="Replay position"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(pct)}
          aria-valuetext={`${(vt / 1000).toFixed(1)} of ${(total / 1000).toFixed(1)} seconds`}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onKeyDown={onKeyDown}
        >
          <div className="rail" />
          <div className="done" style={{ width: `${pct}%` }} />
          <div className="ticks">
            {ticks.map((t) => (
              <span
                key={t.i}
                className="tick"
                style={{ left: `calc(${t.left}% - 1px)`, background: `var(${t.color})` }}
              />
            ))}
          </div>
          <div className="head" style={{ left: `${pct}%` }} />
        </div>
        <select
          id="speed"
          aria-label="Replay speed"
          value={speed}
          onChange={(e) => set({ speed: Number(e.target.value) })}
        >
          {[0.5, 1, 2, 4, 8].map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
        <select id="runsel" aria-label="Run" value={runId} onChange={(e) => void selectRun(e.target.value)}>
          {runs.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
        {runId.startsWith("rec:") && (
          <a
            className="chipbtn download"
            href={`/api/recordings/${encodeURIComponent(runId.slice(4))}?embed=1`}
            download={runId.slice(4)}
            title="Download this recording, with attachments under 1 MB embedded"
          >
            Download
          </a>
        )}
        <span className={`live${live ? " on" : ""}`}>
          <i />
          {live ? "Live" : "Replay"}
        </span>
      </div>
    </div>
  );
}
