// A waterfall from `waterfallGeometry`: totals in a neutral ink, rises and falls in the diverging pair (blue up,
// red down) with a sign on every value, dotted links carrying each level to the next bar, and a tooltip per step.

import { formatValue, type VisualRows, type WaterfallVisual, waterfallGeometry } from "@argus/core";
import { useState } from "react";
import { tipHandlers } from "./tip.tsx";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…` : s);

export function Waterfall({ v, w, h }: { v: WaterfallVisual; w: number; h: number; rows: VisualRows }) {
  const [hot, setHot] = useState<number | null>(null);
  const g = waterfallGeometry(v, w, h);
  const band = g.plot.w / v.steps.length;
  const chars = Math.max(4, Math.floor(band / 6.2));
  return (
    <svg className="vis-svg" width={w} height={h} aria-label={v.title}>
      {g.ticks.map((t) => (
        <g key={t.value}>
          {t.value !== 0 && <line className="grid" x1={g.plot.x} x2={g.plot.x + g.plot.w} y1={t.pos} y2={t.pos} />}
          <text className="tick" x={g.plot.x - 6} y={t.pos + 3.5} textAnchor="end">
            {t.label}
          </text>
        </g>
      ))}
      <line className="axis" x1={g.plot.x} x2={g.plot.x + g.plot.w} y1={g.zero} y2={g.zero} />
      {g.links.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: links follow the steps' fixed order
        <line key={i} className="wf-link" x1={l.x1} x2={l.x2} y1={l.y} y2={l.y} />
      ))}
      {g.bars.map((b, i) => {
        const s = v.steps[i];
        if (!s) return null;
        return (
          <g key={s.label} opacity={hot !== null && hot !== i ? 0.4 : 1}>
            <rect className={`wf-bar ${b.tone}`} x={b.rect.x} y={b.rect.y} width={b.rect.w} height={b.rect.h} rx={2} />
            {s.emphasis && (
              <rect
                className="wf-emph"
                x={b.rect.x - 3}
                y={b.rect.y - 3}
                width={b.rect.w + 6}
                height={b.rect.h + 6}
                rx={4}
              />
            )}
            <text className="val" x={b.center} y={b.valueY} textAnchor="middle">
              {b.label}
            </text>
            <text
              className={`cat${s.total ? " total" : ""}`}
              x={b.center}
              y={g.plot.y + g.plot.h + 16}
              textAnchor="middle"
            >
              {clip(s.label, chars)}
            </text>
            <rect
              className="hit"
              x={b.center - band / 2}
              y={g.plot.y}
              width={band}
              height={g.plot.h + 24}
              tabIndex={0}
              aria-label={`${s.label}: ${b.label}`}
              {...tipHandlers(
                s.label,
                [
                  { label: s.total ? "Total" : "Change", value: b.label },
                  ...(s.total ? [] : [{ label: "Running total", value: formatValue(s.end, v.unit) }]),
                ],
                () => setHot(i),
                () => setHot(null),
              )}
            />
          </g>
        );
      })}
    </svg>
  );
}
