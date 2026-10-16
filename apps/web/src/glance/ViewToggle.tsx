import { workspace } from "../engine/player.ts";
import { setView, useApp } from "../engine/store.ts";

/**
 * Switches between the whole-run canvas, the team canvas (when there is a team), the one-step-at-a-time Glance
 * view, and the every-agent Board.
 */
export function ViewToggle() {
  const view = useApp((s) => s.view);
  const team = useApp(() => workspace.roster.length > 1);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring form semantics to a toolbar
    <div className="viewtoggle" role="group" aria-label="View">
      <button
        className="chipbtn"
        type="button"
        aria-pressed={view === "canvas"}
        onClick={() => setView("canvas")}
        title="The whole run on one canvas, with how each step led to the next"
      >
        Canvas
      </button>
      {(team || view === "team") && (
        <button
          className="chipbtn"
          type="button"
          aria-pressed={view === "team"}
          onClick={() => setView("team")}
          title="Every agent's work on one canvas, with a cursor for each"
        >
          Team
        </button>
      )}
      <button
        className="chipbtn"
        type="button"
        aria-pressed={view === "glance"}
        onClick={() => setView("glance")}
        title="One step at a time: what the agent is doing now and what it found"
      >
        Glance
      </button>
      <button
        className="chipbtn"
        type="button"
        aria-pressed={view === "board"}
        onClick={() => setView("board")}
        title="Every agent at once: who needs you, who is working, what each last produced"
      >
        Board
      </button>
    </div>
  );
}
