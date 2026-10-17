// Bars from `barGeometry`. Marks follow the dataviz specs: thin, 4px rounded data end on a square baseline, a 2px
// surface gap between touching marks, hairline recessive grid, a legend for 2+ series, and a value at the tip
// only where it fits. Everything else lives in the tooltip and the screen-reader table.

import {
  type BarEnd,
  type BarVisual,
  barGeometry,
  formatValue,
  type Rect,
  roundedBarPath,
  type ViewMeta,
  type VisualRows,
} from "@argus/core";
import { useState } from "react";
import { tipHandlers } from "./tip.tsx";

const GAP = 2;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…` : s);

/** Up to two lines of at most `n` characters, broken at the space nearest the middle; the rest is clipped. */
function wrapLabel(s: string, n: number): string[] {
  if (s.length <= n) return [s];
  const spaces = [...s.matchAll(/ /g)].map((m) => m.index ?? 0).filter((i) => i > 0 && i <= n);
  const at = spaces.at(-1);
  if (at === undefined) return [clip(s, n)];
  return [s.slice(0, at), clip(s.slice(at + 1), n)];
}
export const seriesColor = (i: number) => `var(--series-${i + 1})`;

export function BarChart({
  v,
  w,
  h,
  rows,
}: {
  v: BarVisual & { view?: ViewMeta };
  w: number;
  h: number;
  rows: VisualRows;
}) {
  const [hot, setHot] = useState<number | null>(null);
  const g = barGeometry(v, w, h);
  const horizontal = g.orientation === "horizontal";
  const n = v.categories.length;
  const band = (horizontal ? g.plot.h : g.plot.w) / n;
  const last = v.series.length - 1;
  const single = v.series.length === 1;
  const labelBars = !v.stacked && single && (horizontal || band >= 30);

  // the agent's emphasis: the categories it picked stay full strength, the rest recede
  const x = v.view?.x;
  const emph = new Set(
    (v.view?.emphasis ?? []).flatMap((e) => (x && e.where[x] !== undefined ? [String(e.where[x])] : [])),
  );
  const labelW = horizontal ? g.plot.x - 16 : 0;
  const catChars = horizontal ? Math.floor((labelW - 8) / 6.2) : Math.max(3, Math.floor((band - 4) / 6.2));
  // vertical labels wrap to two lines rather than being dropped; only a very narrow band thins them
  const step = horizontal || band >= 24 ? 1 : Math.ceil(30 / band);

  /** a bar's rectangle with the surface gap taken out, and which end (if any) is rounded */
  const mark = (rect: Rect, si: number, value: number): { rect: Rect; end: BarEnd } => {
    const pos = value >= 0;
    const dataEnd: BarEnd = horizontal ? (pos ? "right" : "left") : pos ? "top" : "bottom";
    let { x, y, w: bw, h: bh } = rect;
    if (v.stacked) {
      const lead = si > 0 ? GAP / 2 : 0;
      const trail = si < last ? GAP / 2 : 0;
      if (horizontal) {
        x += lead;
        bw -= lead + trail;
      } else {
        y += trail;
        bh -= lead + trail;
      }
    } else if (!single) {
      if (horizontal) {
        y += GAP / 2;
        bh -= GAP;
      } else {
        x += GAP / 2;
        bw -= GAP;
      }
    }
    return { rect: { x, y, w: Math.max(0, bw), h: Math.max(0, bh) }, end: v.stacked && si < last ? "none" : dataEnd };
  };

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
        {g.ticks.map((t) =>
          horizontal ? (
            <g key={t.value}>
              {t.value !== 0 && <line className="grid" x1={t.pos} x2={t.pos} y1={g.plot.y} y2={g.plot.y + g.plot.h} />}
              <text className="tick" x={t.pos} y={g.plot.y + g.plot.h + 14} textAnchor="middle">
                {t.label}
              </text>
            </g>
          ) : (
            <g key={t.value}>
              {t.value !== 0 && <line className="grid" x1={g.plot.x} x2={g.plot.x + g.plot.w} y1={t.pos} y2={t.pos} />}
              <text className="tick" x={g.plot.x - 6} y={t.pos + 3.5} textAnchor="end">
                {t.label}
              </text>
            </g>
          ),
        )}
        {horizontal ? (
          <line className="axis" x1={g.zero} x2={g.zero} y1={g.plot.y} y2={g.plot.y + g.plot.h} />
        ) : (
          <line className="axis" x1={g.plot.x} x2={g.plot.x + g.plot.w} y1={g.zero} y2={g.zero} />
        )}

        {g.groups.map((grp, gi) => {
          const dim = hot !== null && hot !== gi;
          const total = grp.bars.reduce((s, b) => s + b.value, 0);
          const hit: Rect = horizontal
            ? { x: 16, y: grp.center - band / 2, w: w - 32, h: band }
            : { x: grp.center - band / 2, y: g.plot.y, w: band, h: g.plot.h + 26 };
          const tipRows = [
            ...grp.bars.map((b) => ({
              key: seriesColor(b.series),
              label: v.series[b.series]?.name ?? "",
              value: b.label,
            })),
            ...(v.stacked && v.series.length > 1 ? [{ label: "Total", value: formatValue(total, v.unit) }] : []),
          ];
          return (
            <g
              key={grp.label}
              opacity={dim ? 0.35 : hot === null && emph.size && !emph.has(grp.label) ? 0.45 : 1}
              className="grp"
            >
              {grp.bars.map((b) => {
                const m = mark(b.rect, b.series, b.value);
                if (m.rect.w <= 0 || m.rect.h <= 0) return null;
                return <path key={b.series} d={roundedBarPath(m.rect, m.end)} fill={seriesColor(b.series)} />;
              })}
              {labelBars && grp.bars[0] && <TipLabel bar={grp.bars[0]} horizontal={horizontal} />}
              {v.stacked && <StackTotal grp={grp} total={formatValue(total, v.unit)} horizontal={horizontal} />}
              {horizontal ? (
                <text className="cat" x={g.plot.x - 8} y={grp.center + 3.5} textAnchor="end">
                  {clip(grp.label, catChars)}
                </text>
              ) : (
                gi % step === 0 && (
                  <text className="cat" textAnchor="middle">
                    {wrapLabel(grp.label, catChars).map((line, li) => (
                      <tspan key={line} x={grp.center} y={g.plot.y + g.plot.h + 14 + li * 11}>
                        {line}
                      </tspan>
                    ))}
                  </text>
                )
              )}
              <rect
                className="hit"
                x={hit.x}
                y={hit.y}
                width={hit.w}
                height={hit.h}
                tabIndex={0}
                aria-label={`${grp.label}: ${tipRows.map((r) => `${r.label} ${r.value}`).join(", ")}`}
                {...tipHandlers(
                  grp.label,
                  tipRows,
                  () => setHot(gi),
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

type Bar = ReturnType<typeof barGeometry>["groups"][number]["bars"][number];

function TipLabel({ bar, horizontal }: { bar: Bar; horizontal: boolean }) {
  const neg = bar.value < 0;
  const { x, y, w, h } = bar.rect;
  return horizontal ? (
    <text className="val" x={neg ? x - 6 : x + w + 6} y={y + h / 2 + 3.5} textAnchor={neg ? "end" : "start"}>
      {bar.label}
    </text>
  ) : (
    <text className="val" x={x + w / 2} y={neg ? y + h + 12 : y - 5} textAnchor="middle">
      {bar.label}
    </text>
  );
}

function StackTotal({
  grp,
  total,
  horizontal,
}: {
  grp: ReturnType<typeof barGeometry>["groups"][number];
  total: string;
  horizontal: boolean;
}) {
  const ends = grp.bars.filter((b) => b.rect.w > 0 || b.rect.h > 0);
  const tip = ends.at(-1);
  if (!tip) return null;
  const { x, y, w, h } = tip.rect;
  return horizontal ? (
    <text className="val" x={x + w + 6} y={y + h / 2 + 3.5}>
      {total}
    </text>
  ) : (
    <text className="val" x={x + w / 2} y={y - 5} textAnchor="middle">
      {total}
    </text>
  );
}
