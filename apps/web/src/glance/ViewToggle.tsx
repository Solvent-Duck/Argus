import { currentBoard, workspace } from "../engine/player.ts";
import { setView, useApp } from "../engine/store.ts";

/**
 * Switches between ways of looking at an agent's work: the whole-run canvas, the team canvas (when there is a
 * team), and the one-step-at-a-time Glance view. Home, the Board, is a step back (see HomeButton).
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
    </div>
  );
}

/** Back to the Board, with how many agents are waiting on you there. */
export function HomeButton() {
  useApp((s) => s.rev);
  const waiting = currentBoard().filter((w) => w.attention === "input").length;
  return (
    <button
      className="chipbtn home-btn"
      type="button"
      onClick={() => setView("board")}
      title="Every agent at once: who needs you, who is working, what each last produced"
    >
      <span aria-hidden="true">←</span> Board
      {waiting > 0 && (
        <span className="home-waiting">
          {waiting}
          <span className="sr-only"> waiting for you</span>
        </span>
      )}
    </button>
  );
}
