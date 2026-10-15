// One tooltip for every visual. It lives in a portal at the document root, so it ignores the canvas zoom and
// is never clipped by a node. Rows are React children, so series and category names (agent-supplied text)
// are never parsed as markup.

import type { FocusEvent, PointerEvent } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";

export interface TipRow {
  /** CSS colour of the series key; omit for a plain row */
  key?: string;
  label: string;
  value: string;
}
export interface TipData {
  x: number;
  y: number;
  title: string;
  rows: TipRow[];
}

const useTip = create<{ tip: TipData | null; show: (t: TipData) => void; hide: () => void }>((set) => ({
  tip: null,
  show: (tip) => set({ tip }),
  hide: () => set({ tip: null }),
}));

/** Handlers that show `title`/`rows` for a mark on hover and on keyboard focus. */
export function tipHandlers(title: string, rows: TipRow[], onShow?: () => void, onHide?: () => void) {
  const { show, hide } = useTip.getState();
  return {
    onPointerMove: (e: PointerEvent) => {
      onShow?.();
      show({ x: e.clientX, y: e.clientY, title, rows });
    },
    onPointerLeave: () => {
      onHide?.();
      hide();
    },
    onFocus: (e: FocusEvent<Element>) => {
      const r = e.currentTarget.getBoundingClientRect();
      onShow?.();
      show({ x: r.left + r.width / 2, y: r.top + r.height / 2, title, rows });
    },
    onBlur: () => {
      onHide?.();
      hide();
    },
  };
}

export function TipLayer() {
  const tip = useTip((s) => s.tip);
  if (!tip) return null;
  const left = Math.min(tip.x + 14, window.innerWidth - 240);
  const top = Math.min(tip.y + 14, window.innerHeight - 40 - tip.rows.length * 20);
  return createPortal(
    <div className="viz-tip" role="tooltip" style={{ left, top }}>
      <div className="viz-tip-title">{tip.title}</div>
      {tip.rows.map((r) => (
        <div className="viz-tip-row" key={`${r.label}:${r.value}`}>
          {r.key ? <i className="key" style={{ background: r.key }} /> : <i className="key none" />}
          <b>{r.value}</b>
          <span>{r.label}</span>
        </div>
      ))}
    </div>,
    document.body,
  );
}
