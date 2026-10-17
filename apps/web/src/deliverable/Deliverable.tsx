// The deliverable's parts, shared by its canvas card and the Board widget: the bottom line (with a verdict pill),
// a progress bar with one segment per step, and the steps as a checklist. Each status has a glyph as well as a
// colour, so state is never colour alone. `fresh` marks what changed since you last looked.

import { DELIVERABLE_ROWS, type Progress, type SceneNode, type Step, type Verdict } from "@argus/core";

const STEP_GLYPH: Record<Step["status"], string> = { todo: "○", doing: "◐", done: "●", blocked: "✕" };
const VERDICT: Record<Verdict, string> = { go: "Go", hold: "Hold", "no-go": "No-go", "n/a": "n/a" };

export function BottomLine({
  bottom,
  fresh,
}: {
  bottom: { line: string; verdict?: Verdict; confidence?: string };
  fresh?: boolean;
}) {
  return (
    <div className={`dl-bottom${fresh ? " fresh" : ""}`}>
      {bottom.verdict && (
        <span
          className={`dl-verdict v-${bottom.verdict}`}
          title={bottom.confidence ? `${bottom.confidence} confidence` : undefined}
        >
          {VERDICT[bottom.verdict]}
        </span>
      )}
      <span className="dl-line" title={bottom.line}>
        {bottom.line}
      </span>
    </div>
  );
}

export function ProgressBar({ steps, progress }: { steps: Pick<Step, "label" | "status">[]; progress: Progress }) {
  const label = `${progress.done} of ${progress.total} done${progress.blocked ? ` · ${progress.blocked} blocked` : ""}`;
  return (
    <div className="dl-progress" role="img" aria-label={label}>
      <div className="dl-segs">
        {steps.map((s) => (
          <i key={s.label} className={`s-${s.status}`} title={`${s.label}: ${s.status}`} />
        ))}
      </div>
      <span className="dl-count">{label}</span>
    </div>
  );
}

export function StepList({ steps, max }: { steps: (Step & { fresh?: boolean })[]; max?: number }) {
  const shown = max && steps.length > max ? steps.slice(0, max) : steps;
  return (
    <ul className="dl-steps">
      {shown.map((s) => (
        <li key={s.label} className={`s-${s.status}${s.fresh ? " fresh" : ""}`} title={s.note ?? s.label}>
          <span className="g" aria-hidden="true">
            {STEP_GLYPH[s.status]}
          </span>
          <span className="l">{s.label}</span>
          {s.note && <span className="n">{s.note}</span>}
          <span className="sr-only">{s.status}</span>
        </li>
      ))}
      {shown.length < steps.length && <li className="more">+{steps.length - shown.length} more</li>}
    </ul>
  );
}

/** The canvas card: rows sized from core's `DELIVERABLE_ROWS`, so the node is exactly as tall as its content. */
export function DeliverableCard({ n }: { n: Extract<SceneNode, { type: "deliverable" }> }) {
  return (
    <div className="dl-card">
      <div className="dl-head" style={{ height: DELIVERABLE_ROWS.head }}>
        <div className="dl-kicker">
          {n.kind ?? "Deliverable"}
          {n.distilled && (
            <span
              className="dl-distilled"
              title="Built from the agent's answer after the turn, not declared by the agent"
            >
              distilled
            </span>
          )}
        </div>
        <div className="dl-title" title={n.title}>
          {n.title}
        </div>
        <ProgressBar steps={n.steps} progress={n.progress} />
      </div>
      {n.goal && (
        <div className="dl-goal" style={{ height: DELIVERABLE_ROWS.goal }} title={n.goal}>
          {n.goal}
        </div>
      )}
      {n.bottom && (
        <div style={{ height: DELIVERABLE_ROWS.bottom }}>
          <BottomLine bottom={n.bottom} />
        </div>
      )}
      <StepList steps={n.steps} />
    </div>
  );
}
