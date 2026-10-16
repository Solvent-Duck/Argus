import { setView, useApp } from "../engine/store.ts";

/** Switches between the whole-run canvas, the one-step-at-a-time Glance view, and the every-agent Board. */
export function ViewToggle() {
  const view = useApp((s) => s.view);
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
