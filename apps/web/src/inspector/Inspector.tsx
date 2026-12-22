// Inspector: everything behind the selected card. Facts from the run state, plus the raw events for its
// tool calls (the call, its input, its result and structured output, and any permission or question trail).

import type { AgentEvent, ContentBlock, SceneNode } from "@argus/core";
import { useMemo } from "react";
import { Glyph, type GlyphName } from "../canvas/glyphs.tsx";
import { CALL_GLYPH } from "../canvas/NodeView.tsx";
import { agentView, currentScene } from "../engine/player.ts";
import { set, useApp } from "../engine/store.ts";

const MAX = 20_000;
const pretty = (v: unknown) => {
  const s = typeof v === "string" ? v : JSON.stringify(v, null, 2);
  return s.length > MAX ? `${s.slice(0, MAX)}\n… ${s.length - MAX} more characters` : s;
};
const secs = (ms: number | null | undefined) => (ms == null ? "" : `${(ms / 1000).toFixed(1)}s`);

interface CallTrail {
  id: string;
  name: string;
  input: unknown;
  result?: { text: unknown; structured: unknown; isError: boolean };
  events: AgentEvent[];
}

/** Finds the raw events for these tool calls. Linear in the run, once per selection. */
function trailsFor(toolIds: string[]): CallTrail[] {
  const want = new Set(toolIds);
  const byId = new Map<string, CallTrail>();
  const controlTool = new Map<string, string>(); // control id -> tool_use id
  for (const ev of agentView().events) {
    if (ev.type === "argus") {
      const { id = "", tool_use_id: tid } = ev as { id?: string; tool_use_id?: string };
      if (ev.subtype === "control_request" && tid && byId.has(tid)) controlTool.set(id, tid);
      const owner = controlTool.get(id);
      if (owner && ev.subtype?.startsWith("control_")) byId.get(owner)?.events.push(ev);
      continue;
    }
    const content = (ev as { message?: { content?: unknown } }).message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content as ContentBlock[]) {
      if (b.type === "tool_use" && want.has(String(b.id)))
        byId.set(String(b.id), { id: String(b.id), name: String(b.name), input: b.input, events: [ev] });
      if (b.type === "tool_result" && want.has(String(b.tool_use_id))) {
        const t = byId.get(String(b.tool_use_id));
        if (!t) continue;
        t.result = {
          text: b.content,
          structured: (ev as { tool_use_result?: unknown }).tool_use_result,
          isError: !!b.is_error,
        };
        t.events.push(ev);
      }
    }
  }
  return [...byId.values()];
}

function glyphOf(n: SceneNode): GlyphName {
  switch (n.type) {
    case "call":
      return CALL_GLYPH[n.kind];
    case "query":
    case "dot":
      return "query";
    case "source":
      return "source";
    case "choice":
      return "choice";
    case "figure":
    case "visual":
    case "deliverable":
      return "artifact";
    case "attachment":
      return "attach";
    default:
      return "thought";
  }
}

function Facts({ n }: { n: SceneNode }) {
  const S = agentView().state;
  const rows: [string, React.ReactNode][] = [];
  if (n.turn) rows.push(["Turn", n.turn]);
  if (n.scope && n.scope !== "main") rows.push(["Inside", S.workById.get(`w:${n.scope}`)?.label ?? "a sub-agent"]);
  if (n.type === "call") {
    const w = S.workById.get(n.id);
    rows.push(["Tool", <code key="t">{n.tool}</code>], ["Kind", n.kind], ["Status", n.status]);
    if (n.server) rows.push(["Server", n.server]);
    if (n.permission) rows.push(["Permission", n.permission]);
    if (w) rows.push(["Started", secs(w.t)], ["Took", w.doneT != null ? secs(w.doneT - w.t) : "still running"]);
  } else if (n.type === "query") {
    const q = S.queries.find((x) => x.id === n.id);
    rows.push(["Tool", <code key="t">{n.tool}</code>], ["Results", q?.results.length ?? 0], ["Status", n.status]);
    if (q) rows.push(["Took", q.doneT != null ? secs(q.doneT - q.t) : "still running"]);
  } else if (n.type === "source") {
    const s = S.srcByUrl.get(n.url);
    rows.push(
      [
        "Address",
        /^https?:/.test(n.url) ? (
          <a key="u" href={n.url} target="_blank" rel="noopener noreferrer">
            {n.url}
          </a>
        ) : (
          <code key="u">{n.url}</code>
        ),
      ],
      ["Read", s?.toolIds.length ? `${s.toolIds.length} time${s.toolIds.length > 1 ? "s" : ""}` : "no"],
    );
    if (s?.origin) rows.push(["Origin", s.origin]);
    for (const [claim, stance] of Object.entries(s?.stance ?? {})) rows.push([`On “${claim}”`, stance]);
  } else if (n.type === "figure") {
    rows.push(["Value", n.value], ["Source", n.trace.text]);
  } else if (n.type === "visual") {
    const view = n.visual.view;
    rows.push(["Kind", n.visual.kind]);
    if (view) {
      rows.push(["Intent", view.intent]);
      if (view.requested) rows.push(["Asked for", view.requested]);
      for (const [i, w] of view.warnings.entries()) rows.push([i ? `Chooser (${i + 1})` : "Chooser", w]);
      if (view.unmet) rows.push(["Wanted", view.unmet]);
    }
    if (n.trace.summary) rows.push(["Sources", n.trace.summary.text]);
  } else if (n.type === "deliverable") {
    const p = n.progress;
    rows.push(["Steps", `${p.done} of ${p.total} done${p.blocked ? `, ${p.blocked} blocked` : ""}`]);
    if (n.distilled) rows.push(["Origin", "Distilled from the answer after the turn; the agent did not declare it"]);
    if (n.goal) rows.push(["Goal", n.goal]);
    if (n.bottom) rows.push(["Bottom line", `${n.bottom.verdict ? `${n.bottom.verdict} · ` : ""}${n.bottom.line}`]);
  } else if (n.type === "choice") {
    const c = n.tally.counts;
    rows.push(["Support", c.support], ["Mixed", c.mixed], ["Dispute", c.dispute], ["Independent", n.tally.independent]);
  } else if (n.type === "attachment") {
    rows.push(
      ["File", n.name],
      ["Kind", n.kind],
      ["Size", `${(n.bytes / 1024).toFixed(1)} KB`],
      ["In work folder", <code key="p">{n.path}</code>],
    );
  } else if (n.type === "turn") {
    rows.push(["From", n.by], ["Asked", n.text]);
  }
  if (n.tokens) rows.push(["Added to context", `${n.tokens.toLocaleString()} tokens`]);
  if (!rows.length) return null;
  return (
    <dl className="facts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Inspector() {
  const selected = useApp((s) => s.selected);
  const rev = useApp((s) => s.rev);
  const node = selected ? currentScene().byId.get(selected) : undefined;
  const toolIds = node?.toolIds ?? [];
  const key = toolIds.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: rev picks up results that arrive while selected
  const trails = useMemo(() => (key ? trailsFor(key.split(",")) : []), [key, rev]);
  if (!node || node.type === "colhead") return null;
  const title =
    "label" in node && typeof node.label === "string"
      ? node.label
      : node.type === "source"
        ? node.title
        : node.type === "choice"
          ? node.text
          : node.type === "turn"
            ? `Turn ${node.n}`
            : node.type;

  return (
    <aside className="inspector noscroll" aria-label="Inspector">
      <header>
        <Glyph name={glyphOf(node)} />
        <h2 title={title}>{title}</h2>
        <button
          type="button"
          className="chipbtn icon"
          aria-label="Close inspector (Esc)"
          onClick={() => set({ selected: null })}
        >
          ×
        </button>
      </header>
      <div className="inspector-body">
        <Facts n={node} />
        {trails.map((t) => (
          <section key={t.id} className="trail">
            {trails.length > 1 && <h3>{t.id}</h3>}
            <h4>Input</h4>
            <pre>{pretty(t.input)}</pre>
            {t.result ? (
              <>
                <h4>{t.result.isError ? "Error" : "Result"}</h4>
                <pre className={t.result.isError ? "err" : ""}>{pretty(t.result.text)}</pre>
                {t.result.structured !== undefined && (
                  <details>
                    <summary>Structured output</summary>
                    <pre>{pretty(t.result.structured)}</pre>
                  </details>
                )}
              </>
            ) : (
              <p className="pending">No result yet.</p>
            )}
            <details>
              <summary>Raw events ({t.events.length})</summary>
              <pre>{pretty(t.events)}</pre>
            </details>
          </section>
        ))}
      </div>
    </aside>
  );
}
