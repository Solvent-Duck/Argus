// Small multiples from `facetLayout`: one small line per group, the group's name and latest value above each, the
// agent's emphasis outlined, and a tooltip per panel. Panels share a scale, noted once, unless they measure things
// of very different size; then each has its own, and the panel says its range.

import { type FacetVisual, facetLayout, facetPath, formatValue, type VisualRows } from "@argus/core";
import { tipHandlers } from "./tip.tsx";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…` : s);

export function Facet({ v, w, rows }: { v: FacetVisual; w: number; rows: VisualRows }) {
  const L = facetLayout(v, w);
  const span = `${v.categories[0] ?? ""}–${v.categories.at(-1) ?? ""}`;
  const rangeOf = (d: { min: number; max: number }) => `${formatValue(d.min, v.unit)}–${formatValue(d.max, v.unit)}`;
  return (
    <div className="vis-facet" style={{ top: rows.body.y, height: rows.body.h }}>
      <div className="grid" style={{ gridTemplateColumns: `repeat(${L.cols}, ${L.cellW}px)` }}>
        {v.panels.map((p, pi) => {
          const { d, last } = facetPath(p.values, L, pi);
          const own = L.domains[pi];
          const lastText = last ? formatValue(last.value, v.unit) : "";
          // the name takes the head's width less the latest value
          const nameChars = Math.max(6, Math.floor((L.cellW - 16 - lastText.length * 7 - 6) / 6.2));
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
                  {clip(p.name, nameChars)}
                </span>
                {last && <span className="last">{lastText}</span>}
              </div>
              {!L.shared && own && <span className="own">{rangeOf(own)}</span>}
              <svg width={L.cellW} height={L.cellH} aria-hidden="true">
                <path className="vis-line" d={d} stroke="var(--series-1)" />
                {last && <circle cx={last.x} cy={last.y} r={2.5} fill="var(--series-1)" />}
              </svg>
            </button>
          );
        })}
      </div>
      <div className="scale">
        {L.shared ? `Same scale: ${rangeOf(L.domain)}, ${span}` : `Each panel on its own scale, ${span}`}
        {L.more > 0 ? ` · ${L.more} more` : ""}
      </div>
    </div>
  );
}
