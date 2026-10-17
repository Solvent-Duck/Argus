// A funnel from `funnelGeometry`: one centred bar per stage, as wide as its share of the first, the count on the
// bar (or beside it when the bar is too narrow) and the conversion from the stage before under each label.

import { type FunnelVisual, formatPct, formatValue, funnelGeometry, type VisualRows } from "@argus/core";
import { tipHandlers } from "./tip.tsx";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…` : s);

export function Funnel({ v, w, rows }: { v: FunnelVisual; w: number; rows: VisualRows }) {
  const g = funnelGeometry(v, w, rows.body.y);
  return (
    <svg className="vis-svg" width={w} height={rows.body.y + rows.body.h} aria-label={v.title}>
      {g.rows.map((r, i) => {
        const s = v.stages[i];
        if (!s) return null;
        const value = formatValue(s.value, v.unit);
        const conv = s.conversion === null ? "" : `${formatPct(s.conversion * 100)} of previous`;
        return (
          <g key={s.label}>
            <text className={`cat${s.emphasis ? " strong" : ""}`} x={14} y={r.y + 15}>
              {clip(s.label, 18)}
            </text>
            {conv && (
              <text className="tick" x={14} y={r.y + 28}>
                {conv}
              </text>
            )}
            <rect
              className={`fn-bar${s.emphasis ? " emph" : ""}`}
              {...{ x: r.bar.x, y: r.bar.y, width: r.bar.w, height: r.bar.h }}
              rx={3}
            />
            <text
              className={r.valueInside ? "fn-val inside" : "val"}
              x={r.valueInside ? r.bar.x + r.bar.w / 2 : r.bar.x + r.bar.w + 6}
              y={r.bar.y + r.bar.h / 2 + 4}
              textAnchor={r.valueInside ? "middle" : "start"}
            >
              {value}
            </text>
            <rect
              className="hit"
              x={10}
              y={r.y}
              width={w - 20}
              height={r.bar.h + 8}
              tabIndex={0}
              aria-label={`${s.label}: ${value}${conv ? `, ${conv}` : ""}`}
              {...tipHandlers(s.label, [
                { label: "Count", value },
                { label: "Of the first stage", value: formatPct(s.share * 100) },
                ...(conv ? [{ label: "From the stage before", value: formatPct((s.conversion ?? 0) * 100) }] : []),
              ])}
            />
          </g>
        );
      })}
    </svg>
  );
}
