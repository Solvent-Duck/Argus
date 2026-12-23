// The Board: every agent in the workspace at once, for watching them passively. One widget per agent, packed
// like a masonry wall, the ones that need you biggest and first. Clicking a widget opens that agent's work.

import type { BoardWidget } from "@argus/core";
import { ThemeButton } from "../canvas/CanvasControls.tsx";
import { currentBoard, workspace } from "../engine/player.ts";
import { setView, useApp } from "../engine/store.ts";
import { useFleet } from "../fleet/useFleet.ts";
import { Widget } from "./Widget.tsx";

/** The way to the fleet, saying what is going on there: a session waiting elsewhere should not go unseen here. */
function FleetButton() {
  const { fleet } = useFleet();
  return (
    <button
      className="chipbtn"
      type="button"
      onClick={() => setView("fleet")}
      title="Every session at once, wherever it was started, by repository and branch"
    >
      All repositories
      {fleet.input > 0 && <span className="board-count waiting">{fleet.input} waiting</span>}
      {fleet.active > 0 && <span className="board-count">{fleet.active} working</span>}
    </button>
  );
}

export function BoardView() {
  useApp((s) => s.rev);
  useApp((s) => s.seen);
  // whole seconds are enough for "2m ago" and fading thoughts
  const second = useApp((s) => Math.floor(s.vt / 1000));
  const widgets = currentBoard();
  const team = workspace.roster.length > 1;
  const bridge = useApp((s) => s.bridge);
  return (
    <section id="board" aria-label="Board: every agent at once">
      <div className="board-top">
        <Summary widgets={widgets} />
        <div className="glance-actions">
          {bridge && <FleetButton />}
          {team && (
            <button
              className="chipbtn"
              type="button"
              onClick={() => setView("team")}
              title="Every agent's work on one canvas, with a cursor for each"
            >
              Team canvas
            </button>
          )}
          <ThemeButton />
        </div>
      </div>
      <div className="board-grid">
        {widgets.map((w) => (
          <Widget key={w.agent} w={w} vt={second * 1000} />
        ))}
      </div>
    </section>
  );
}

function Summary({ widgets }: { widgets: BoardWidget[] }) {
  const count = (a: BoardWidget["attention"]) => widgets.filter((w) => w.attention === a).length;
  const parts = [
    [count("input"), "waiting for you"],
    [count("review"), "ready for review"],
    [count("active"), "working"],
  ] as const;
  const shown = parts.filter(([n]) => n > 0);
  return (
    <p className="board-summary" aria-live="polite">
      <strong>{widgets.length === 1 ? "1 agent" : `${widgets.length} agents`}</strong>
      {shown.length > 0
        ? shown.map(([n, label]) => (
            <span key={label} className={`board-count ${label.split(" ")[0]}`}>
              {n} {label}
            </span>
          ))
        : widgets.length > 0 && <span className="board-count">all quiet</span>}
    </p>
  );
}
