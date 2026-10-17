// Small multiples from `facetLayout`: one small line per group on a shared scale, the group's name and latest value
// above each, the shared range noted once, the agent's emphasis outlined, and a tooltip per panel.

import { type FacetVisual, facetLayout, facetPath, formatValue, type VisualRows } from "@argus/core";
import { tipHandlers } from "./tip.tsx";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…` : s);

export function Facet({ v, w, rows }: { v: FacetVisual; w: number; rows: VisualRows }) {
  const L = facetLayout(v, w);
  const range = `${formatValue(L.domain.min, v.unit)}–${formatValue(L.domain.max, v.unit)}, ${v.categories[0] ?? ""}–${v.categories.at(-1) ?? ""}`;
  return (
    <div className="vis-facet" style={{ top: rows.body.y, height: rows.body.h }}>
      <div className="grid" style={{ gridTemplateColumns: `repeat(${L.cols}, ${L.cellW}px)` }}>
        {v.panels.map((p) => {
          const { d, last } = facetPath(p.values, L);
          return (
            // a button, so the panel's numbers are reachable by keyboard; the tooltip shows on focus
            <button
              type="button"
              key={p.name}
              className={`panel${p.emphasis ? " emph" : ""}`}
              style={{ height: L.cellH }}
              aria-label={`${p.name}: ${p.values.map((x, i) => `${v.categories[i]} ${x === null ? "–" : formatValue(x, v.unit)}`).join(", ")}`}
              {...tipHandlers(
                p.name,
                p.values.map((x, i) => ({
                  label: v.categories[i] ?? "",
                  value: x === null ? "–" : formatValue(x, v.unit),
                })),
              )}
            >
              <div className="head">
                <span className="name" title={p.name}>
                  {clip(p.name, 18)}
                </span>
                {last && <span className="last">{formatValue(last.value, v.unit)}</span>}
              </div>
              <svg width={L.cellW} height={L.cellH} aria-hidden="true">
                <path className="vis-line" d={d} stroke="var(--series-1)" />
                {last && <circle cx={last.x} cy={last.y} r={2.5} fill="var(--series-1)" />}
              </svg>
            </button>
          );
        })}
      </div>
      <div className="scale">
        Same scale: {range}
        {L.more > 0 ? ` · ${L.more} more` : ""}
      </div>
    </div>
  );
}
