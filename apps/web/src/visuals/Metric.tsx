import {
  deltaText,
  deltaTone,
  METRIC_ROWS,
  type MetricVisual,
  metricText,
  sparkPath,
  type VisualRows,
} from "@argus/core";

const SPARK_PAD = 14;

export function Metric({ v, w, rows }: { v: MetricVisual; w: number; rows: VisualRows }) {
  let y = rows.body.y;
  const valueTop = y;
  y += METRIC_ROWS.value;
  const deltaTop = y;
  if (v.delta) y += METRIC_ROWS.delta;
  const sparkTop = y;

  const tone = v.delta ? deltaTone(v.delta) : "neutral";
  const sw = w - 2 * SPARK_PAD;
  const sh = METRIC_ROWS.spark - 14;
  const spark = v.spark ? sparkPath(v.spark, sw - 8, sh) : null;
  return (
    <>
      <div className="vis-value" style={{ top: valueTop, height: METRIC_ROWS.value }}>
        {metricText(v)}
      </div>
      {v.delta && (
        <div className={`vis-delta ${tone}`} style={{ top: deltaTop, height: METRIC_ROWS.delta }}>
          <svg width="9" height="9" viewBox="0 0 9 9" aria-hidden="true">
            {v.delta.value > 0 && <path d="M4.5 1 8 7.5H1z" fill="currentColor" />}
            {v.delta.value < 0 && <path d="M4.5 8 1 1.5h7z" fill="currentColor" />}
            {v.delta.value === 0 && <path d="M1 4.5h7" stroke="currentColor" strokeWidth="1.6" />}
          </svg>
          <span>{deltaText(v.delta)}</span>
        </div>
      )}
      {spark && v.spark && (
        <svg
          className="vis-spark"
          style={{ top: sparkTop, left: SPARK_PAD }}
          width={sw}
          height={METRIC_ROWS.spark}
          role="img"
          aria-label={`Trend over ${v.spark.length} points, from ${v.spark[0]} to ${v.spark.at(-1)}`}
        >
          <g transform={`translate(4,7)`}>
            <path d={spark.d} className="line" />
            <circle cx={spark.last.x} cy={spark.last.y} r="4" className="end" />
          </g>
        </svg>
      )}
    </>
  );
}
