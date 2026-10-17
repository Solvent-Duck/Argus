// A timeline from `timelineLayout`: one row per event in date order down a rule, the date in mono on the left,
// the event and its second line on the right, the agent's emphasis in bold with a ringed dot, and a count of the
// events not shown.

import { type TimelineVisual, timelineLayout, type VisualRows } from "@argus/core";

export function Timeline({ v, rows }: { v: TimelineVisual; rows: VisualRows }) {
  const L = timelineLayout(v);
  return (
    <div className="vis-timeline" style={{ top: rows.body.y, height: rows.body.h }}>
      <ol>
        {v.events.map((e, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: events keep their date order
          <li key={i} className={e.emphasis ? "emph" : undefined} style={{ height: L.rowH }}>
            <span className="when" title={e.end ? `${e.when} – ${e.end}` : e.when}>
              {e.when}
            </span>
            <i className="dot" aria-hidden="true" />
            <span className="what">
              <span className="label" title={e.label}>
                {e.label}
                {e.end && <span className="end"> → {e.end}</span>}
              </span>
              {e.detail && (
                <span className="detail" title={e.detail}>
                  {e.detail}
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
      {L.more > 0 && (
        <div className="more">
          {L.more} more event{L.more === 1 ? "" : "s"}
        </div>
      )}
    </div>
  );
}
