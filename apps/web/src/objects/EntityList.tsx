// Entities as chips, best fit first: a ring that fills with the fit score, the name, the subtitle, the few facts
// that decide fit, and the reason for the score, each wrapped by core. Rows and heights come from core's `entityLayout`.

import { ENTITY_BADGE, type EntityItem, type EntityVisual, entityLayout, type VisualRows } from "@argus/core";
import { tipHandlers } from "../visuals/tip.tsx";

const KIND_GLYPH: Record<EntityItem["kind"], string> = { company: "▦", person: "●", fund: "◆", product: "▲" };

export function EntityList({ v, rows }: { v: EntityVisual; rows: VisualRows }) {
  const L = entityLayout(v);
  return (
    <div className="obj-list" style={{ top: rows.body.y, height: rows.body.h }}>
      {L.rows.map(({ item, y, h, lines, sub = [], facts = [] }) => {
        const score = item.fit ? Math.round(item.fit.score) : null;
        return (
          <div
            key={item.id}
            className="ent"
            data-entity={item.id}
            style={{ top: y, height: h }}
            {...tipHandlers(item.name, [
              ...(score !== null ? [{ label: "Fit", value: `${score} / 100` }] : []),
              ...Object.entries(item.attributes ?? {}).map(([k, val]) => ({ label: k, value: String(val) })),
            ])}
          >
            <span
              className={`ent-fit${score === null ? " none" : ""}`}
              style={{ width: ENTITY_BADGE - 6, height: ENTITY_BADGE - 6, ["--fit" as string]: `${score ?? 0}%` }}
              role="img"
              aria-label={score === null ? "No fit score" : `Fit ${score} of 100`}
            >
              <b>{score ?? "–"}</b>
            </span>
            <div className="ent-text" style={{ left: ENTITY_BADGE + 8 }}>
              <div className="ent-name">
                <i className="ent-kind" title={item.kind} aria-hidden="true">
                  {KIND_GLYPH[item.kind]}
                </i>
                {item.name}
              </div>
              {sub.map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines are positional
                <div key={i} className="ent-sub">
                  {l}
                </div>
              ))}
              {facts.map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines are positional
                <div key={i} className="ent-facts">
                  {l}
                </div>
              ))}
              {lines.map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines are positional
                <div key={i} className="ent-why">
                  {l}
                </div>
              ))}
            </div>
          </div>
        );
      })}
      {L.more > 0 && (
        <div className="obj-more" style={{ top: L.rows.reduce((a, r) => Math.max(a, r.y + r.h), 0) }}>
          {L.more} more
        </div>
      )}
    </div>
  );
}
