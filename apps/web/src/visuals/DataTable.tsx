// A table from `tableLayout`: numbers right-aligned and compact, status words with a dot and their label, an
// in-cell bar on one numeric column for comparisons, emphasised rows tinted, and a count of the rows not shown.

import { cellText, type TableVisual, tableLayout, type VisualRows } from "@argus/core";
import { cellFill } from "./Heatmap.tsx";

const BAR_W = 48;

export function DataTable({ v, rows }: { v: TableVisual; rows: VisualRows }) {
  const L = tableLayout(v);
  const shown = v.rows.slice(0, L.shown);
  const max = v.bars === null ? 0 : Math.max(0, ...v.rows.map((r) => Number(r.cells[v.bars as number] ?? 0)));
  return (
    <div className="vis-table" style={{ top: rows.body.y, height: rows.body.h }}>
      <div className="tr th" style={{ height: L.headH }}>
        {v.columns.map((c, i) => (
          <span
            key={c.name}
            className={L.cols[i]?.align}
            style={{ left: L.cols[i]?.x, width: L.cols[i]?.w }}
            title={c.name}
          >
            {c.name}
            {c.unit && c.unit !== "%" && !/^[$€£¥]$/.test(c.unit) ? ` (${c.unit})` : ""}
          </span>
        ))}
      </div>
      {shown.map((r, ri) => (
        <div
          // rows have no id of their own; their position is stable for a given visual
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          key={ri}
          className={`tr${r.emphasis ? " emph" : ""}`}
          style={{ top: L.headH + ri * L.rowH, height: L.rowH }}
        >
          {v.columns.map((c, i) => {
            const val = r.cells[i] ?? null;
            const text = cellText(val, c.unit);
            const tone = r.tones[i];
            const col = L.cols[i];
            return (
              <span key={c.name} className={col?.align} style={{ left: col?.x, width: col?.w }} title={text}>
                {tone && <i className="dot" style={{ background: cellFill(tone, 1) }} />}
                {v.bars === i && typeof val === "number" && max > 0 && (
                  <b className="bar" style={{ width: Math.max(2, (val / max) * BAR_W) }} />
                )}
                <span className="t">{text}</span>
              </span>
            );
          })}
        </div>
      ))}
      {L.more > 0 && (
        <div className="tr more" style={{ top: L.headH + L.shown * L.rowH, height: 20 }}>
          {L.more} more row{L.more === 1 ? "" : "s"}
        </div>
      )}
    </div>
  );
}
