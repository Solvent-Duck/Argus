// Points from `pointGeometry`: 9px markers with a 2px surface ring so overlaps stay visible, recessive grid on
// both axes, axis titles, a legend for 2-3 colour groups, direct labels when there are few points (else only on
// the agent's emphasis), and a tooltip per point.

import { formatValue, type PointVisual, pointGeometry, type VisualRows } from "@argus/core";
import { useState } from "react";
import { seriesColor } from "./BarChart.tsx";
import { tipHandlers } from "./tip.tsx";

const LABEL_ALL = 6;

export function PointChart({ v, w, h, rows }: { v: PointVisual; w: number; h: number; rows: VisualRows }) {
  const [hot, setHot] = useState<number | null>(null);
  const g = pointGeometry(v, w, h);
  const labelAll = v.points.length <= LABEL_ALL;
  return (
    <>
      {v.series.length > 1 && rows.legend && (
        <div className="vis-legend" style={{ top: rows.legend.y, height: rows.legend.h }}>
          {v.series.map((s, i) => (
            <span key={s} title={s}>
              <i style={{ background: seriesColor(i), borderRadius: "50%" }} />
              {s}
            </span>
          ))}
        </div>
      )}
      <svg className="vis-svg" width={w} height={h} aria-label={v.title}>
        <text className="cat" x={g.plot.x} y={g.plot.y - 8}>
          {v.yLabel}
        </text>
        {g.yTicks.map((t) => (
          <g key={`y${t.value}`}>
            <line className="grid" x1={g.plot.x} x2={g.plot.x + g.plot.w} y1={t.pos} y2={t.pos} />
            <text className="tick" x={g.plot.x - 6} y={t.pos + 3.5} textAnchor="end">
              {t.label}
            </text>
          </g>
        ))}
        {g.xTicks.map((t) => (
          <g key={`x${t.value}`}>
            <line className="grid" x1={t.pos} x2={t.pos} y1={g.plot.y} y2={g.plot.y + g.plot.h} />
            <text className="tick" x={t.pos} y={g.plot.y + g.plot.h + 14} textAnchor="middle">
              {t.label}
            </text>
          </g>
        ))}
        <text className="cat" x={g.plot.x + g.plot.w} y={g.plot.y + g.plot.h + 30} textAnchor="end">
          {v.xLabel}
        </text>
        {g.points.map(({ cx, cy, i }) => {
          const p = v.points[i];
          if (!p) return null;
          const dim = hot !== null && hot !== i;
          return (
            <g key={i} opacity={dim ? 0.35 : 1}>
              {p.emphasis && <circle cx={cx} cy={cy} r={8} fill="none" stroke="var(--ink)" strokeWidth={1.5} />}
              <circle className="vis-dot" cx={cx} cy={cy} r={4.5} fill={seriesColor(p.series)} />
              {p.label && (labelAll || p.emphasis || hot === i) && (
                <text className="val halo" x={cx + 8} y={cy + 3.5}>
                  {p.label}
                </text>
              )}
              <circle
                className="hit"
                cx={cx}
                cy={cy}
                r={9}
                tabIndex={0}
                aria-label={`${p.label ?? `Point ${i + 1}`}: ${v.xLabel} ${formatValue(p.x, v.xUnit)}, ${v.yLabel} ${formatValue(p.y, v.yUnit)}`}
                {...tipHandlers(
                  p.label ?? `Point ${i + 1}`,
                  [
                    { label: v.xLabel, value: formatValue(p.x, v.xUnit) },
                    { label: v.yLabel, value: formatValue(p.y, v.yUnit) },
                    ...(v.series.length > 1
                      ? [{ key: seriesColor(p.series), label: "Group", value: v.series[p.series] ?? "" }]
                      : []),
                  ],
                  () => setHot(i),
                  () => setHot(null),
                )}
              />
            </g>
          );
        })}
      </svg>
    </>
  );
}
