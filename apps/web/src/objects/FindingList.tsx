// Findings worst first under a strip of counts. Severity wears the reserved status colours and always a glyph too,
// so colour never carries it alone; a mitigated finding fades and says so. Rows come from core's `findingLayout`.

import {
  FINDING_GLYPH,
  type FindingVisual,
  findingLayout,
  SEVERITIES,
  type Severity,
  severityCounts,
  type Tone,
  type VisualRows,
} from "@argus/core";

export const SEVERITY_TONE: Record<Severity, Tone> = {
  critical: "critical",
  high: "serious",
  medium: "warning",
  low: "neutral",
  info: "neutral",
};
export const SEVERITY_GLYPH: Record<Severity, string> = { critical: "✕", high: "!!", medium: "!", low: "–", info: "i" };

export function SeverityDot({ severity, size = 16 }: { severity: Severity; size?: number }) {
  return (
    <i
      className={`sev sev-${severity}`}
      style={{ width: size, height: size, background: `var(--status-${SEVERITY_TONE[severity]})` }}
      role="img"
      aria-label={severity}
    >
      {SEVERITY_GLYPH[severity]}
    </i>
  );
}

export function FindingList({ v, rows }: { v: FindingVisual; rows: VisualRows }) {
  const L = findingLayout(v);
  const counts = severityCounts(v.items);
  const mitigated = v.items.filter((x) => x.status === "mitigated").length;
  return (
    <div className="obj-list" style={{ top: rows.body.y, height: rows.body.h }}>
      <div className="fnd-head" style={{ height: L.headH }}>
        {SEVERITIES.filter((s) => counts[s]).map((s) => (
          <span key={s} className={`fnd-count sev-${s}`}>
            <SeverityDot severity={s} size={12} />
            {counts[s]} {s}
          </span>
        ))}
        {mitigated > 0 && <span className="fnd-count mitigated">✓ {mitigated} mitigated</span>}
      </div>
      {L.rows.map(({ item, y, h, lines }) => (
        <div
          key={item.id}
          className={`fnd ${item.status}`}
          data-finding={item.id}
          data-severity={item.severity}
          style={{ top: y, height: h }}
        >
          <SeverityDot severity={item.severity} />
          <div className="fnd-text" style={{ left: FINDING_GLYPH + 14 }}>
            {lines.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines are positional
              <div key={i} className="fnd-line">
                {l}
              </div>
            ))}
            <div className="fnd-meta">
              <span className="fnd-sev">{item.severity}</span>
              {item.area && <span>{item.area}</span>}
              {item.status === "mitigated" && <span className="fnd-ok">✓ mitigated</span>}
              {item.evidence?.length ? (
                <span>
                  {item.evidence.length} source{item.evidence.length === 1 ? "" : "s"}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      ))}
      {L.more > 0 && (
        <div className="obj-more" style={{ top: L.rows.reduce((a, r) => Math.max(a, r.y + r.h), 0) }}>
          {L.more} more
        </div>
      )}
    </div>
  );
}
