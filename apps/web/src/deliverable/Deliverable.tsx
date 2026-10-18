// The deliverable's parts, shared by its canvas card and the Board widget: the bottom line (with a verdict pill),
// a progress bar with one segment per step, and the steps as a checklist. Each status has a glyph as well as a
// colour, so state is never colour alone. `fresh` marks what changed since you last looked. On the canvas the text
// is wrapped by core's `deliverableLayout`, so the card is exactly as tall as its content; on the Board it wraps
// in the page's flow.

import {
  type DeliverableLayout,
  deliverableLayout,
  type Progress,
  type SceneNode,
  type Step,
  type Verdict,
} from "@argus/core";

/** Lines wrapped by core, one block each. */
function Lines({ lines }: { lines: string[] }) {
  return (
    <>
      {lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines are positional
        <span key={i} className="ln">
          {l}
        </span>
      ))}
    </>
  );
}

const STEP_GLYPH: Record<Step["status"], string> = { todo: "○", doing: "◐", done: "●", blocked: "✕" };
const VERDICT: Record<Verdict, string> = { go: "Go", hold: "Hold", "no-go": "No-go", "n/a": "n/a" };

export function BottomLine({
  bottom,
  fresh,
  lines,
}: {
  bottom: { line: string; verdict?: Verdict; confidence?: string };
  fresh?: boolean;
  /** the line wrapped by core, on the canvas */
  lines?: string[];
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
      <span className={`dl-line${lines ? " wrapped" : ""}`} title={bottom.line}>
        {lines ? <Lines lines={lines} /> : bottom.line}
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

export function StepList({
  steps,
  max,
  rows,
}: {
  steps: (Step & { fresh?: boolean })[];
  max?: number;
  /** each step's wrapped label and note and its height, on the canvas */
  rows?: DeliverableLayout["steps"];
}) {
  const shown = max && steps.length > max ? steps.slice(0, max) : steps;
  return (
    <ul className={`dl-steps${rows ? " wrapped" : ""}`}>
      {shown.map((s, i) => {
        const row = rows?.[i];
        return (
          <li
            key={s.label}
            className={`s-${s.status}${s.fresh ? " fresh" : ""}`}
            title={s.note ? `${s.label}: ${s.note}` : s.label}
            style={row ? { height: row.h } : undefined}
          >
            <span className="g" aria-hidden="true">
              {STEP_GLYPH[s.status]}
            </span>
            <span className="tx">
              <span className="l">{row ? <Lines lines={row.label} /> : s.label}</span>
              {s.note && <span className="n">{row ? <Lines lines={row.note} /> : s.note}</span>}
            </span>
            <span className="sr-only">{s.status}</span>
          </li>
        );
      })}
      {shown.length < steps.length && <li className="more">+{steps.length - shown.length} more</li>}
    </ul>
  );
}

/** The canvas card: text and rows from core's `deliverableLayout`, so the node is exactly as tall as its content. */
export function DeliverableCard({ n }: { n: Extract<SceneNode, { type: "deliverable" }> }) {
  const L = deliverableLayout(n);
  return (
    <div className="dl-card">
      <div className="dl-head" style={{ height: L.headH }}>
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
          <Lines lines={L.title} />
        </div>
        <ProgressBar steps={n.steps} progress={n.progress} />
      </div>
      {n.goal && (
        <div className="dl-goal" style={{ height: L.goalH }} title={n.goal}>
          <Lines lines={L.goal} />
        </div>
      )}
      {n.bottom && (
        <div style={{ height: L.bottomH }}>
          <BottomLine bottom={n.bottom} lines={L.bottom} />
        </div>
      )}
      <StepList steps={n.steps} rows={L.steps} />
    </div>
  );
}
