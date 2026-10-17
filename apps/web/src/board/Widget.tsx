// One agent on the Board. What it shows depends on what the agent needs from you:
// input (the request itself, answerable here), review (its answer and output graphic), active (the step it is
// on), idle (just its output graphic and name), empty (its name and role).
// An agent with a deliverable shows it in fixed regions instead of text: what it is producing, the bottom line,
// its lead view, and its steps as a progress bar, with what changed since you last looked marked. A wide widget
// puts the lead view beside the text, so it stays short enough for the next widget to show above the fold
// (the glance eval, scripts/glance, measures this); the step list shows only while there is no view yet.

import type { BoardWidget } from "@argus/core";
import { type CSSProperties, useLayoutEffect, useRef } from "react";
import { Avatar } from "../chat/AgentBar.tsx";
import { ControlCard } from "../chat/ControlCard.tsx";
import { BottomLine, ProgressBar, StepList } from "../deliverable/Deliverable.tsx";
import { openAgent } from "../engine/player.ts";
import { splitLead } from "../glance/lead.ts";
import { duration, FitVisual, StageBody, withoutCitations } from "../glance/StageCard.tsx";

const BADGE: Partial<Record<BoardWidget["attention"], string>> = {
  input: "Needs your input",
  review: "Ready for review",
  active: "Working",
};

export function Widget({ w, vt }: { w: BoardWidget; vt: number }) {
  const ref = useMasonrySpan<HTMLElement>();
  const ago = w.attention !== "empty" && vt > w.since ? duration(vt - w.since) : "";
  const lead = w.answer ? splitLead(withoutCitations(w.answer)).lead : "";
  const d = w.deliverable;
  const done = w.attention === "review" || w.attention === "idle";
  // the step list is the deliverable's shape until there is a view; after that, and once it is done, the progress
  // bar says the same in one line
  const steps = d && d.steps.length > 0 && w.attention === "active" && !w.visual;
  // the lead view shows on every widget with a deliverable, a request to you included
  const side = d && w.visual;
  return (
    <article
      ref={ref}
      className={`widget ${w.size} ${w.attention}`}
      data-agent={w.agent}
      style={{ "--agent-color": w.color } as CSSProperties}
      aria-labelledby={`widget-${w.agent}`}
    >
      <header className="widget-head">
        <Avatar agent={w} size={w.size === "s" ? 22 : 28} />
        <div className="widget-who">
          {/* the whole widget is this button's hit area (see .widget-open::after) */}
          <button
            id={`widget-${w.agent}`}
            className="widget-open"
            type="button"
            onClick={() => openAgent(w.agent)}
            title={`Open ${w.name}'s work`}
          >
            {w.name}
          </button>
          {w.size !== "s" && w.role && <span className="widget-role">{w.role}</span>}
        </div>
        {w.delta && (
          <span className="widget-delta" title={`Since you last looked: ${w.delta.text}`}>
            +{w.delta.count} new
          </span>
        )}
        {BADGE[w.attention] && (
          <span className="widget-badge">
            {BADGE[w.attention]}
            {w.waiting > 1 && ` · ${w.waiting}`}
          </span>
        )}
      </header>

      <div className={`widget-split${side ? " has-side" : ""}`}>
        <div className="widget-main">
          {w.size !== "s" && d ? (
            <p className="widget-producing" title={w.prompt}>
              {d.kind && <span className="widget-kind">{d.kind}</span>}
              {d.distilled && (
                <span className="widget-kind distilled" title="Built from the agent's answer after the turn">
                  Distilled
                </span>
              )}
              {d.title}
              {d.others > 0 && <span className="widget-others"> · +{d.others} more</span>}
            </p>
          ) : (
            w.size !== "s" && w.prompt && <p className="widget-prompt">{w.prompt}</p>
          )}

          {/* a small widget drops the title line, but not the word that says the agent didn't write this */}
          {w.size === "s" && d?.distilled && (
            <p className="widget-producing">
              <span className="widget-kind distilled" title="Built from the agent's answer after the turn">
                Distilled
              </span>
            </p>
          )}
          {d?.bottom && <BottomLine bottom={d.bottom} fresh={d.bottom.fresh} />}

          {(w.size !== "s" || w.attention === "empty") && !(d?.bottom && done) && (
            <p className="widget-headline">
              {w.headline}
              {ago && <span className="widget-ago">{w.attention === "active" ? ago : `${ago} ago`}</span>}
            </p>
          )}
          {w.attention === "active" && <div className="stage-progress" aria-hidden="true" />}
          {w.detail && w.attention !== "idle" && <p className="widget-detail">{w.detail}</p>}

          {w.attention === "input" && w.control && (
            // above the widget's hit area, so its buttons answer instead of opening the agent
            <div className="widget-control">
              <ControlCard control={w.control} />
            </div>
          )}

          {d && <ProgressBar steps={d.steps} progress={d.progress} />}
          {steps && d && <StepList steps={d.steps} max={w.size === "l" ? 8 : 5} />}
        </div>
        {side && w.visual && (
          <div className="widget-visual widget-side">
            <FitVisual item={w.visual} />
          </div>
        )}
      </div>

      {!d && w.attention === "active" && w.stage && w.stage.kind !== "answer" && w.stage.kind !== "control" && (
        <div className="widget-stage">
          <StageBody stage={w.stage} />
        </div>
      )}

      {done && (
        <>
          {!d && w.visual && (
            <div className="widget-visual">
              <FitVisual item={w.visual} />
            </div>
          )}
          {w.figures.length > 0 && (
            <ul className="stage-figures">
              {w.figures.map((f) => (
                <li key={f.id} className={`figure-tile ${f.trace.level}`} title={f.trace.text}>
                  <span className="fig-value">{f.value}</span>
                  <span className="fig-label">{f.label}</span>
                </li>
              ))}
            </ul>
          )}
          {lead && !d?.bottom && (w.attention === "review" || (!w.visual && !w.figures.length)) && (
            <p className="widget-answer">{lead.replace(/[*_`#]/g, "")}</p>
          )}
          {w.size === "s" && ago && <p className="widget-foot">Finished {ago} ago</p>}
        </>
      )}
    </article>
  );
}

/**
 * Masonry packing on a CSS grid: rows are a few pixels tall and each widget spans as many as its content needs,
 * so widgets of any height pack like bricks, and `grid-auto-flow: dense` fills the gaps.
 */
function useMasonrySpan<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const grid = el?.parentElement;
    if (!el || !grid) return;
    // widgets align to the start of their area (see .widget), so their own height is their content's
    const fit = () => {
      const cs = getComputedStyle(grid);
      const row = Number.parseFloat(cs.gridAutoRows) || 4;
      const gap = Number.parseFloat(cs.rowGap) || 0;
      const h = el.getBoundingClientRect().height;
      el.style.gridRowEnd = `span ${Math.max(1, Math.ceil((h + gap) / (row + gap)))}`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return ref;
}
