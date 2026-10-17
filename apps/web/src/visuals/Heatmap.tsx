// A heatmap from `heatmapLayout`: two category axes and a cell per pair. Status scales (red/amber/green and the
// like) use the reserved status colours, each with a glyph so colour never carries meaning alone; numbers and other
// ordered scales use one sequential hue. Emphasised cells get an outline; every cell has a tooltip.

import { type HeatCell, type HeatmapVisual, heatmapLayout, type Tone, type VisualRows } from "@argus/core";
import { tipHandlers } from "./tip.tsx";

const GAP = 2;
const GLYPH: Partial<Record<Tone, string>> = { good: "✓", warning: "!", serious: "!!", critical: "✕", neutral: "–" };
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…` : s);

/** Fill for a cell: a status colour, or a step of the sequential ramp (7 steps, CSS vars per theme). */
export function cellFill(tone: Tone, level: number): string {
  if (tone !== "seq") return `var(--status-${tone})`;
  return `var(--seq-${1 + Math.round(Math.min(1, Math.max(0, level)) * 6)})`;
}

export function Heatmap({ v, w, rows }: { v: HeatmapVisual; w: number; rows: VisualRows }) {
  const L = heatmapLayout(v);
  const x0 = 14 + L.labelW;
  const y0 = rows.body.y + L.headH;
  const emph = v.view.emphasis;
  const hit = (ri: number, ci: number) =>
    emph.some((e) =>
      Object.entries(e.where).every(([k, val]) =>
        k === v.xLabel ? v.columns[ci] === String(val) : k === v.yLabel ? v.rows[ri] === String(val) : false,
      ),
    );
  const showText = L.cellW >= 40;
  return (
    <>
      {rows.legend && (
        <div className="vis-legend" style={{ top: rows.legend.y, height: rows.legend.h }}>
          {v.scale === "sequential" ? (
            <span className="hm-ramp">
              {v.legend[0]?.label}
              <i className="hm-gradient" />
              {v.legend.at(-1)?.label}
              {v.unit ? ` ${v.unit}` : ""}
            </span>
          ) : (
            v.legend.map((l) => (
              <span key={l.label} title={l.label}>
                <i className="hm-key" style={{ background: cellFill(l.tone, l.level) }}>
                  {GLYPH[l.tone] ?? ""}
                </i>
                {l.label}
              </span>
            ))
          )}
        </div>
      )}
      <svg className="vis-svg" width={w} height={rows.body.y + rows.body.h} aria-label={v.title}>
        {v.columns.map((c, ci) => {
          const cx = x0 + ci * L.cellW + L.cellW / 2;
          return L.angled ? (
            <text key={c} className="cat" transform={`translate(${cx - 2},${y0 - 6}) rotate(-40)`} textAnchor="start">
              {clip(c, 16)}
            </text>
          ) : (
            <text key={c} className="cat" x={cx} y={y0 - 7} textAnchor="middle">
              {clip(c, Math.floor(L.cellW / 6.2))}
            </text>
          );
        })}
        {v.rows.map((r, ri) => (
          <g key={r}>
            <text className="cat" x={x0 - 8} y={y0 + ri * L.cellH + L.cellH / 2 + 3.5} textAnchor="end">
              {clip(r, 18)}
            </text>
            {v.columns.map((c, ci) => {
              const cell = v.cells[ri]?.[ci] ?? null;
              const x = x0 + ci * L.cellW + GAP / 2;
              const y = y0 + ri * L.cellH + GAP / 2;
              const cw = L.cellW - GAP;
              const ch = L.cellH - GAP;
              return (
                <g key={c}>
                  <rect
                    className={`hm-cell${cell ? "" : " empty"}`}
                    x={x}
                    y={y}
                    width={cw}
                    height={ch}
                    rx={3}
                    fill={cell ? cellFill(cell.tone, cell.level) : undefined}
                  />
                  {cell && <CellText cell={cell} x={x + cw / 2} y={y + ch / 2 + 4} text={showText} />}
                  {hit(ri, ci) && (
                    <rect className="hm-emph" x={x - 1} y={y - 1} width={cw + 2} height={ch + 2} rx={4} />
                  )}
                  <rect
                    className="hit"
                    x={x}
                    y={y}
                    width={cw}
                    height={ch}
                    tabIndex={0}
                    aria-label={`${r}, ${c}: ${cell?.label ?? "no value"}`}
                    {...tipHandlers(`${r} · ${c}`, [
                      {
                        label: v.view.color ?? "value",
                        value: cell ? `${cell.label}${v.unit ? ` ${v.unit}` : ""}` : "–",
                      },
                      ...emph.filter((e) => e.note && hit(ri, ci)).map((e) => ({ label: "Note", value: e.note ?? "" })),
                    ])}
                  />
                </g>
              );
            })}
          </g>
        ))}
      </svg>
    </>
  );
}

function CellText({ cell, x, y, text }: { cell: HeatCell; x: number; y: number; text: boolean }) {
  if (cell.tone !== "seq")
    return (
      <text className={`hm-glyph t-${cell.tone}`} x={x} y={y} textAnchor="middle">
        {GLYPH[cell.tone] ?? ""}
      </text>
    );
  if (!text) return null;
  return (
    <text className={`hm-num ${cell.level > 0.5 ? "on-strong" : "on-weak"}`} x={x} y={y} textAnchor="middle">
      {clip(cell.label, 6)}
    </text>
  );
}
