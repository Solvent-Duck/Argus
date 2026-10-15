import { type CalloutVisual, calloutLines, type VisualRows } from "@argus/core";

const TONE = { finding: "Finding", decision: "Decision", caveat: "Caveat" } as const;

/** Lines are split in core with the same rule `visualSize` used, so the node is exactly tall enough. */
export function Callout({ v, rows }: { v: CalloutVisual; rows: VisualRows }) {
  return (
    <div className="vis-callout" style={{ top: rows.body.y, height: rows.body.h }}>
      {calloutLines(v).map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional and never reordered
        <div key={i}>{line}</div>
      ))}
    </div>
  );
}

export const toneLabel = (v: CalloutVisual): string => TONE[v.tone];
