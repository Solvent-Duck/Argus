// A ring from `donutGeometry` with a legend that carries the labels (slices themselves stay unlabeled).
// Slots follow the slice order, so a slice keeps its colour for the life of the visual.

import { type DonutVisual, donutGeometry, formatPct, formatValue, type VisualRows } from "@argus/core";
import { useState } from "react";
import { seriesColor } from "./BarChart.tsx";
import { tipHandlers } from "./tip.tsx";

const ROW = 22;

export function Donut({ v, w, rows }: { v: DonutVisual; w: number; rows: VisualRows }) {
  const [hot, setHot] = useState<number | null>(null);
  const r = Math.min(62, (rows.body.h - 12) / 2);
  const cx = 16 + r;
  const cy = rows.body.y + rows.body.h / 2;
  const g = donutGeometry(v, cx, cy, r, undefined, 2);
  const legendX = cx + r + 22;
  const legendTop = rows.body.y + (rows.body.h - ROW * v.slices.length) / 2;
  const center = g.totalLabel.length > 12 ? `${g.totalLabel.slice(0, 11)}…` : g.totalLabel;
  // the hole is only so wide: shrink long labels to fit it
  const centerSize = Math.max(10, Math.min(18, (g.inner * 2 - 10) / (center.length * 0.58)));

  const tipFor = (i: number) => {
    const a = g.arcs[i];
    if (!a) return { title: "", rows: [] };
    return {
      title: a.label,
      rows: [
        { key: seriesColor(i), label: "of the total", value: formatPct(a.pct) },
        { label: v.unit ? `in ${v.unit}` : "value", value: formatValue(a.value, v.unit) },
      ],
    };
  };
  const hover = (i: number) => {
    const t = tipFor(i);
    return tipHandlers(
      t.title,
      t.rows,
      () => setHot(i),
      () => setHot(null),
    );
  };

  return (
    <>
      <svg className="vis-svg" width={w} height={rows.body.y + rows.body.h} aria-label={v.title}>
        {g.arcs.map((a, i) => (
          <path
            key={a.label}
            d={a.d}
            fill={seriesColor(i)}
            fillRule="evenodd"
            opacity={hot !== null && hot !== i ? 0.35 : 1}
            className="slice"
            tabIndex={a.d ? 0 : -1}
            aria-label={`${a.label}: ${formatPct(a.pct)}`}
            {...hover(i)}
          />
        ))}
        <text className="donut-total" x={cx} y={cy + 1} textAnchor="middle" style={{ fontSize: centerSize }}>
          {center}
        </text>
        {!v.center && (
          <text className="donut-cap" x={cx} y={cy + 15} textAnchor="middle">
            total
          </text>
        )}
      </svg>
      <div className="vis-donut-legend" style={{ left: legendX, top: legendTop, width: w - legendX - 14 }}>
        {g.arcs.map((a, i) => (
          <div
            key={a.label}
            className={hot === i ? "row hot" : "row"}
            style={{ height: ROW, opacity: hot !== null && hot !== i ? 0.5 : 1 }}
            title={a.label}
            {...hover(i)}
          >
            <i style={{ background: seriesColor(i) }} />
            <span className="name">{a.label}</span>
            <span className="pct">{formatPct(a.pct)}</span>
          </div>
        ))}
      </div>
    </>
  );
}
