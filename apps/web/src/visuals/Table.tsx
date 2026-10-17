// The same numbers as a plain table, visible only to screen readers. Tooltips and labels never gate a value:
// anything drawn is also here.

import {
  cellText,
  deltaText,
  entityFacts,
  entityOrder,
  findingOrder,
  formatPct,
  formatValue,
  metricText,
  type Visual,
} from "@argus/core";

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
          {v.kind === "line" && (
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
                    <td key={s.name}>{cellText(s.values[i] ?? null, v.unit)}</td>
                  ))}
                </tr>
              ))}
            </>
          )}
          {v.kind === "heatmap" && (
            <>
              <tr>
                <td />
                {v.columns.map((c) => (
                  <th key={c} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
              {v.rows.map((r, ri) => (
                <tr key={r}>
                  <th scope="row">{r}</th>
                  {v.columns.map((c, ci) => (
                    <td key={c}>{v.cells[ri]?.[ci]?.label ?? "–"}</td>
                  ))}
                </tr>
              ))}
            </>
          )}
          {v.kind === "table" && (
            <>
              <tr>
                {v.columns.map((c) => (
                  <th key={c.name} scope="col">
                    {c.name}
                  </th>
                ))}
              </tr>
              {v.rows.map((r, ri) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
                <tr key={ri}>
                  {v.columns.map((c, i) => (
                    <td key={c.name}>{cellText(r.cells[i] ?? null, c.unit)}</td>
                  ))}
                </tr>
              ))}
            </>
          )}
          {v.kind === "entity" &&
            entityOrder(v.items).map((x) => (
              <tr key={x.id}>
                <th scope="row">{x.name}</th>
                <td>{x.subtitle ?? ""}</td>
                <td>{x.fit ? `Fit ${Math.round(x.fit.score)} of 100${x.fit.why ? `: ${x.fit.why}` : ""}` : ""}</td>
                <td>{entityFacts(x)}</td>
              </tr>
            ))}
          {v.kind === "finding" &&
            findingOrder(v.items).map((x) => (
              <tr key={x.id}>
                <th scope="row">{x.severity}</th>
                <td>{x.statement}</td>
                <td>{x.area ?? ""}</td>
                <td>{x.status}</td>
              </tr>
            ))}
          {v.kind === "message" && (
            <>
              <tr>
                <th scope="row">To</th>
                <td>{v.to.join(", ")}</td>
              </tr>
              {v.subject && (
                <tr>
                  <th scope="row">Subject</th>
                  <td>{v.subject}</td>
                </tr>
              )}
              <tr>
                <th scope="row">Ask</th>
                <td>{v.ask}</td>
              </tr>
            </>
          )}
          {v.kind === "point" &&
            v.points.map((p, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: points keep the data's order
              <tr key={i}>
                <th scope="row">{p.label ?? `Point ${i + 1}`}</th>
                <td>{`${v.xLabel} ${formatValue(p.x, v.xUnit)}`}</td>
                <td>{`${v.yLabel} ${formatValue(p.y, v.yUnit)}`}</td>
                {v.series.length > 1 && <td>{v.series[p.series]}</td>}
              </tr>
            ))}
          {v.kind === "waterfall" &&
            v.steps.map((st) => (
              <tr key={st.label}>
                <th scope="row">{st.label}</th>
                <td>{`${st.total ? "Total" : "Change"} ${formatValue(st.value, v.unit)}`}</td>
              </tr>
            ))}
          {v.kind === "funnel" &&
            v.stages.map((st) => (
              <tr key={st.label}>
                <th scope="row">{st.label}</th>
                <td>{formatValue(st.value, v.unit)}</td>
                <td>{st.conversion === null ? "" : `${formatPct(st.conversion * 100)} of previous`}</td>
              </tr>
            ))}
          {v.kind === "timeline" &&
            v.events.map((e, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: events keep their date order
              <tr key={i}>
                <th scope="row">{e.end ? `${e.when} – ${e.end}` : e.when}</th>
                <td>{e.label}</td>
                <td>{e.detail ?? ""}</td>
              </tr>
            ))}
          {v.kind === "facet" && (
            <>
              <tr>
                <td />
                {v.categories.map((c) => (
                  <th key={c} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
              {v.panels.map((p) => (
                <tr key={p.name}>
                  <th scope="row">{p.name}</th>
                  {p.values.map((x, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: one cell per category, in order
                    <td key={i}>{cellText(x, v.unit)}</td>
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
