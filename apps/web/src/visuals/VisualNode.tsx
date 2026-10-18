// Draws one `visual` scene node. The shell (title, note, provenance row) is shared; the body is per kind.
// Positions come from core's `visualRows` so the node is exactly as tall as its content.

import { NOTE_MAX_LINES, type SceneNode, visualRows, visualSize } from "@argus/core";
import { EntityList } from "../objects/EntityList.tsx";
import { MessageBody, messageTag, StatusPill } from "../objects/Envelope.tsx";
import { FindingList } from "../objects/FindingList.tsx";
import { BarChart } from "./BarChart.tsx";
import { Callout, toneLabel } from "./Callout.tsx";
import { DataTable } from "./DataTable.tsx";
import { Donut } from "./Donut.tsx";
import { Facet } from "./Facet.tsx";
import { Funnel } from "./Funnel.tsx";
import { Heatmap } from "./Heatmap.tsx";
import { LineChart } from "./LineChart.tsx";
import { Metric } from "./Metric.tsx";
import { PointChart } from "./PointChart.tsx";
import { ScreenReaderTable } from "./Table.tsx";
import { Timeline } from "./Timeline.tsx";
import { Waterfall } from "./Waterfall.tsx";

export type VisualSceneNode = Extract<SceneNode, { type: "visual" }>;

export function VisualNode({ n }: { n: Pick<VisualSceneNode, "visual" | "trace"> }) {
  const v = n.visual;
  const { w, h } = visualSize(v);
  const rows = visualRows(v);
  const summary = n.trace.summary;
  return (
    <div
      className={`vis ${v.kind}${v.kind === "callout" ? ` ${v.tone}` : ""}${v.kind === "message" ? ` ${v.status}` : ""}`}
      style={{ width: w, height: h }}
    >
      <div className="vis-title" style={{ top: rows.title.y, height: rows.title.h }} title={v.title}>
        {v.kind === "callout" && <span className="vis-tag">{toneLabel(v)}</span>}
        {v.kind === "message" && (
          <>
            <span className="vis-tag">{messageTag(v)}</span>
            <StatusPill status={v.status} />
          </>
        )}
        <span className="vis-headline">{v.title}</span>
      </div>
      {v.kind === "metric" && <Metric v={v} w={w} rows={rows} />}
      {v.kind === "bar" && <BarChart v={v} w={w} h={h} rows={rows} />}
      {v.kind === "donut" && <Donut v={v} w={w} rows={rows} />}
      {v.kind === "callout" && <Callout v={v} rows={rows} />}
      {v.kind === "line" && <LineChart v={v} w={w} h={h} rows={rows} />}
      {v.kind === "heatmap" && <Heatmap v={v} w={w} rows={rows} />}
      {v.kind === "table" && <DataTable v={v} rows={rows} />}
      {v.kind === "point" && <PointChart v={v} w={w} h={h} rows={rows} />}
      {v.kind === "waterfall" && <Waterfall v={v} w={w} h={h} rows={rows} />}
      {v.kind === "funnel" && <Funnel v={v} w={w} rows={rows} />}
      {v.kind === "timeline" && <Timeline v={v} rows={rows} />}
      {v.kind === "facet" && <Facet v={v} w={w} rows={rows} />}
      {v.kind === "entity" && <EntityList v={v} rows={rows} />}
      {v.kind === "finding" && <FindingList v={v} rows={rows} />}
      {v.kind === "message" && <MessageBody v={v} rows={rows} />}
      {v.note && rows.note && (
        <div
          className="vis-note"
          style={{ top: rows.note.y, height: rows.note.h, WebkitLineClamp: NOTE_MAX_LINES }}
          title={v.note}
        >
          {v.note}
        </div>
      )}
      {summary && (
        <div className={`vis-trace ${summary.level}`} style={{ top: rows.footer.y, height: rows.footer.h }}>
          {summary.text}
        </div>
      )}
      <ScreenReaderTable v={v} />
    </div>
  );
}
