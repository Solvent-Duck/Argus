// The same numbers as a plain table, visible only to screen readers. Tooltips and labels never gate a value:
// anything drawn is also here.

import { deltaText, formatPct, formatValue, metricText, type Visual } from "@argus/core";

export function ScreenReaderTable({ v }: { v: Visual }) {
  if (v.kind === "callout") return null;
  return (
    <div className="sr-only">
      <table>
        <caption>{v.title}</caption>
        <tbody>
          {v.kind === "metric" && (
            <>
              <tr>
                <th scope="row">Value</th>
                <td>{metricText(v)}</td>
              </tr>
              {v.delta && (
                <tr>
                  <th scope="row">Change</th>
                  <td>{deltaText(v.delta)}</td>
                </tr>
              )}
            </>
          )}
          {v.kind === "bar" && (
            <>
              <tr>
                <td />
                {v.series.map((s) => (
                  <th key={s.name} scope="col">
                    {s.name}
                  </th>
                ))}
              </tr>
              {v.categories.map((c, i) => (
                <tr key={c}>
                  <th scope="row">{c}</th>
                  {v.series.map((s) => (
                    <td key={s.name}>{formatValue(s.values[i] ?? 0, v.unit)}</td>
                  ))}
                </tr>
              ))}
            </>
          )}
          {v.kind === "donut" &&
            v.slices.map((s) => {
              const total = v.slices.reduce((a, b) => a + b.value, 0);
              return (
                <tr key={s.label}>
                  <th scope="row">{s.label}</th>
                  <td>{formatValue(s.value, v.unit)}</td>
                  <td>{formatPct((s.value / total) * 100)}</td>
                </tr>
              );
            })}
        </tbody>
      </table>
    </div>
  );
}
