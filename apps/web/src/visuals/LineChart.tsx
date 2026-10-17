// Lines from `lineGeometry`: 2px strokes, recessive grid, a legend for 2+ series, a crosshair with every series'
// value on hover or focus, and the agent's emphasis as a ringed point with its note. Areas fill under one series.

import { formatValue, type LineVisual, lineGeometry, type VisualRows } from "@argus/core";
import { useState } from "react";
import { seriesColor } from "./BarChart.tsx";
import { tipHandlers } from "./tip.tsx";

export function LineChart({ v, w, h, rows }: { v: LineVisual; w: number; h: number; rows: VisualRows }) {
  const [hot, setHot] = useState<number | null>(null);
  const g = lineGeometry(v, w, h);
  const n = v.categories.length;
  const band = n > 1 ? g.plot.w / (n - 1) : g.plot.w;
  const xField = v.view.x;
  const colorField = v.view.color;
  // emphasis: a point picked by its x value, and by its series when there are several
  const marks = v.view.emphasis.flatMap((e) => {
    const i = xField && e.where[xField] !== undefined ? v.categories.indexOf(String(e.where[xField])) : n - 1;
    const sName = colorField ? e.where[colorField] : undefined;
    const si = sName !== undefined ? v.series.findIndex((s) => s.name === String(sName)) : 0;
    const p = g.series[Math.max(0, si)]?.points.find((x) => x.i === i);
    return p ? [{ ...p, note: e.note, si: Math.max(0, si) }] : [];
  });
  const single = v.series.length === 1;
  const last = single ? g.series[0]?.points.at(-1) : undefined;
  return (
    <>
      {v.series.length > 1 && rows.legend && (
        <div className="vis-legend" style={{ top: rows.legend.y, height: rows.legend.h }}>
          {v.series.map((s, i) => (
            <span key={s.name} title={s.name}>
              <i style={{ background: seriesColor(i) }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
      <svg className="vis-svg" width={w} height={h} aria-label={v.title}>
        {g.ticks.map((t) => (
          <g key={t.value}>
            <line className="grid" x1={g.plot.x} x2={g.plot.x + g.plot.w} y1={t.pos} y2={t.pos} />
            <text className="tick" x={g.plot.x - 6} y={t.pos + 3.5} textAnchor="end">
              {t.label}
            </text>
          </g>
        ))}
        {g.labels.map((l) => (
          <text
            key={l.i}
            className="cat"
            x={l.x}
            y={g.plot.y + g.plot.h + 16}
            textAnchor={l.i === 0 && n > 1 ? "start" : l.i === n - 1 && n > 1 ? "end" : "middle"}
          >
            {l.text}
          </text>
        ))}
        {hot !== null && <line className="axis" x1={g.xs[hot]} x2={g.xs[hot]} y1={g.plot.y} y2={g.plot.y + g.plot.h} />}
        {g.series.map((s, si) => (
          <g key={s.name}>
            {v.area && s.area && <path d={s.area} fill={seriesColor(si)} opacity={0.18} />}
            <path className="vis-line" d={s.d} stroke={seriesColor(si)} />
            {s.points.length === 1 && <circle cx={s.points[0]?.x} cy={s.points[0]?.y} r={4} fill={seriesColor(si)} />}
            {hot !== null &&
              s.points
                .filter((p) => p.i === hot)
                .map((p) => <circle key={p.i} className="vis-point" cx={p.x} cy={p.y} r={4} fill={seriesColor(si)} />)}
          </g>
        ))}
        {last && hot === null && !marks.length && (
          <text className="val halo" x={last.x} y={last.y - 8} textAnchor="end">
            {formatValue(last.value, v.unit)}
          </text>
        )}
        {marks.map((m) => (
          <g key={`${m.si}:${m.i}`} className="vis-emph">
            <circle cx={m.x} cy={m.y} r={6} fill="none" stroke="var(--ink)" strokeWidth={2} />
            <circle cx={m.x} cy={m.y} r={3.5} fill={seriesColor(m.si)} />
            <text
              className="val halo"
              x={m.x}
              y={m.y - 11}
              textAnchor={
                m.x > g.plot.x + g.plot.w * 0.7 ? "end" : m.x < g.plot.x + g.plot.w * 0.3 ? "start" : "middle"
              }
            >
              {m.note ?? formatValue(m.value, v.unit)}
            </text>
          </g>
        ))}
        {v.categories.map((c, i) => {
          const tipRows = v.series.map((s, si) => ({
            key: seriesColor(si),
            label: s.name,
            value: s.values[i] == null ? "–" : formatValue(s.values[i] as number, v.unit),
          }));
          const x = (g.xs[i] ?? 0) - band / 2;
          return (
            <rect
              key={c}
              className="hit"
              x={Math.max(g.plot.x - 8, x)}
              y={g.plot.y}
              width={band}
              height={g.plot.h}
              tabIndex={0}
              aria-label={`${c}: ${tipRows.map((r) => `${r.label} ${r.value}`).join(", ")}`}
              {...tipHandlers(
                c,
                tipRows,
                () => setHot(i),
                () => setHot(null),
              )}
            />
          );
        })}
      </svg>
    </>
  );
}
