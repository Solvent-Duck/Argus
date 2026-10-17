// Degradation: how a visual shrinks for a smaller surface. The agent never designs for the Board; it says what
// matters (order, emphasis), and these rules keep that when there is less room. Pure; returns the visual itself
// when nothing needs to change, so callers can memoise on identity.

import { entityOrder, findingOrder } from "./objects.ts";
import type { HeatmapVisual, Tone, Visual } from "./visual.ts";

/** `card`: the canvas, Glance and the Inspector. `tile`: a Board widget's shape slot. */
export type VisualSize = "card" | "tile";

const TILE = { bars: 6, tableRows: 5, heatRows: 8, entities: 3, findings: 4, timeline: 6, facet: 6 } as const;
const TONE_RANK: Record<Tone, number> = { critical: 0, serious: 1, warning: 2, neutral: 3, seq: 3, good: 4 };

const withNote = (note: string | undefined, add: string) => (note ? `${add} · ${note}` : add).slice(0, 240);

export function degradeVisual(v: Visual, size: VisualSize): Visual {
  if (size === "card") return v;
  switch (v.kind) {
    case "bar": {
      const n = v.categories.length;
      if (n <= TILE.bars) return v;
      const keep = TILE.bars - 1;
      // values are sorted for nominal categories, so the top ones lead; an ordered axis keeps its latest values
      const ordered = v.orientation === "vertical";
      const pick = (xs: number[] | string[]) => (ordered ? xs.slice(n - keep) : xs.slice(0, keep));
      return {
        ...v,
        categories: pick(v.categories) as string[],
        series: v.series.map((s) => ({ ...s, values: pick(s.values) as number[] })),
        note: withNote(v.note, ordered ? `Latest ${keep} of ${n}` : `Top ${keep} of ${n}`),
      };
    }
    case "table": {
      if (v.rows.length <= TILE.tableRows) return v;
      const first = [...v.rows.filter((r) => r.emphasis), ...v.rows.filter((r) => !r.emphasis)];
      return { ...v, rows: first.slice(0, TILE.tableRows) };
    }
    case "heatmap": {
      if (v.rows.length <= TILE.heatRows) return v;
      const order = v.rows.map((_, i) => i).sort((a, b) => worst(v, a) - worst(v, b) || a - b);
      const keep = order.slice(0, TILE.heatRows).sort((a, b) => a - b);
      return {
        ...v,
        rows: keep.map((i) => v.rows[i] ?? ""),
        cells: keep.map((i) => v.cells[i] ?? []),
        note: withNote(v.note, `${TILE.heatRows} of ${v.rows.length} rows, worst first`),
      };
    }
    case "entity": {
      if (v.items.length <= TILE.entities) return v;
      const top = new Set(entityOrder(v.items).slice(0, TILE.entities));
      return {
        ...v,
        items: v.items.filter((x) => top.has(x)),
        note: withNote(v.note, `Top ${TILE.entities} of ${v.items.length} by fit`),
      };
    }
    case "finding": {
      if (v.items.length <= TILE.findings) return v;
      const worst = new Set(findingOrder(v.items).slice(0, TILE.findings));
      return {
        ...v,
        items: v.items.filter((x) => worst.has(x)),
        note: withNote(v.note, `${TILE.findings} of ${v.items.length}, worst first`),
      };
    }
    case "message": {
      // the envelope and the ask carry it; the body folds away
      if (!v.body && !v.previous) return v;
      const { previous: _, ...rest } = v;
      return { ...rest, body: "" };
    }
    case "timeline": {
      if (v.events.length <= TILE.timeline) return v;
      // what the agent emphasised, then the latest events, back in date order
      const idx = v.events.map((_, i) => i);
      const keep = new Set(
        [...idx.filter((i) => v.events[i]?.emphasis), ...idx.slice().reverse()].slice(0, TILE.timeline),
      );
      return { ...v, events: idx.filter((i) => keep.has(i)).map((i) => v.events[i] as (typeof v.events)[number]) };
    }
    case "facet": {
      if (v.panels.length <= TILE.facet) return v;
      // panels are ordered largest first; emphasised ones stay
      const keep = [...v.panels.filter((p) => p.emphasis), ...v.panels.filter((p) => !p.emphasis)].slice(0, TILE.facet);
      return { ...v, panels: v.panels.filter((p) => keep.includes(p)) };
    }
    default:
      return v;
  }
}

/** A row's worst cell, lower is worse: status by severity, an ordinal scale by position (worst first). */
function worst(v: HeatmapVisual, row: number): number {
  const cells = (v.cells[row] ?? []).filter((c) => c !== null);
  if (!cells.length) return Number.POSITIVE_INFINITY;
  if (v.scale === "status") return Math.min(...cells.map((c) => TONE_RANK[c.tone]));
  if (v.scale === "ordinal") return Math.min(...cells.map((c) => c.level));
  return 0; // numbers carry no direction; keep the agent's order
}
