// Inspector: the selected card in full. What it says comes first (the page a source was read as, the instructions, the
// answer, a file's edits), then what it is joined to, each a click away, then its facts and the raw events of its tool
// calls (the call, its input, its result and structured output, and any permission or question trail).

import { type CallRecord, callsOf, cardName, type SceneNode, type Source, textOf } from "@argus/core";
import { type ReactNode, useMemo } from "react";
import { Glyph, type GlyphName } from "../canvas/glyphs.tsx";
import { CALL_GLYPH } from "../canvas/NodeView.tsx";
import { Markdown } from "../chat/markdown.tsx";
import { goTo, sourceClick } from "../engine/goto.ts";
import { agentView, currentScene } from "../engine/player.ts";
import { openSession } from "../engine/runs.ts";
import { set, useApp } from "../engine/store.ts";

const MAX = 20_000;
const pretty = (v: unknown) => {
  const s = typeof v === "string" ? v : JSON.stringify(v, null, 2);
  return s.length > MAX ? `${s.slice(0, MAX)}\n… ${s.length - MAX} more characters` : s;
};
const secs = (ms: number | null | undefined) => (ms == null ? "" : `${(ms / 1000).toFixed(1)}s`);

/** The raw events of these tool calls, from the agent on the canvas. */
const trailsFor = (toolIds: string[]) => callsOf(agentView().events, toolIds);

function glyphOf(n: SceneNode): GlyphName {
  switch (n.type) {
    case "call":
      return CALL_GLYPH[n.kind];
    case "query":
    case "dot":
      return "query";
    case "source":
      return "source";
    case "turn":
      return "user";
    case "answer":
      return "chat";
    case "changes":
      return "effect";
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
    rows.push(["From", n.by]);
  } else if (n.type === "goal") {
    const u = n.usage;
    rows.push(["Turns", n.turns]);
    if (n.model) rows.push(["Model", n.model]);
    if (n.elapsedMs != null) rows.push(["Took", secs(n.elapsedMs)]);
    if (u.output) rows.push(["Wrote", `${u.output.toLocaleString()} tokens`]);
    if (u.context) rows.push(["In context", `${u.context.toLocaleString()} tokens`]);
    if (u.costUsd) rows.push(["Cost", `$${u.costUsd.toFixed(2)}`]);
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

function LinkList({ title, items }: { title: string; items: { id: string; name: string; note?: string }[] }) {
  if (!items.length) return null;
  return (
    <section>
      <h4>{title}</h4>
      <ul className="insp-links">
        {items.map((x) => (
          <li key={x.id}>
            <button type="button" className="linkbtn" onClick={() => goTo(x.id)}>
              {x.name}
            </button>
            {x.note && <span className="muted">{x.note}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The cards this one is joined to on the canvas: what it came from and what it led to. */
function Joined({ n }: { n: SceneNode }) {
  const { edges, byId } = currentScene();
  const ends = (mine: "from" | "to", other: "from" | "to") => {
    const ids = new Set(edges.filter((e) => e[mine] === n.id).map((e) => e[other] ?? ""));
    return [...ids].flatMap((id) => {
      const x = byId.get(id);
      return x ? [{ id, name: cardName(x) }] : [];
    });
  };
  return (
    <>
      <LinkList title="Came from" items={ends("to", "from")} />
      <LinkList title={n.type === "source" ? "Used by" : "Led to"} items={ends("from", "to")} />
    </>
  );
}

/** The sources a card rests on. */
function Sources({ n }: { n: SceneNode }) {
  if (n.type === "source" || n.type === "query") return null;
  const S = agentView().state;
  const items = [...new Set(n.urls)].flatMap((u): Source[] => {
    const s = S.srcByUrl.get(u);
    return s?.read ? [s] : [];
  });
  return (
    <LinkList
      title="Sources"
      items={items.map((s) => ({
        id: s.id,
        name: s.title,
        ...(n.type === "choice" && s.stance[n.text] ? { note: s.stance[n.text] } : {}),
      }))}
    />
  );
}

/** An edit as the lines it took out and put in. */
function Edit({ trail }: { trail: CallRecord }) {
  const input = (trail.input ?? {}) as { old_string?: string; new_string?: string; content?: string };
  const patch = (trail.result?.structured as { structuredPatch?: { lines?: string[] }[] } | undefined)?.structuredPatch;
  const signed = (s: string | undefined, sign: string) => (s ? s.split("\n").map((l) => sign + l) : []);
  const lines = patch?.length
    ? patch.flatMap((h, i) => [...(i ? ["…"] : []), ...(h.lines ?? [])])
    : [...signed(input.old_string, "-"), ...signed(input.new_string ?? input.content, "+")];
  return lines.length ? <Diff lines={lines} /> : <pre>{pretty(trail.input)}</pre>;
}

const DIFF_MAX = 600;
export function Diff({ lines }: { lines: string[] }) {
  return (
    <pre className="diff">
      {lines.slice(0, DIFF_MAX).map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a diff are positional
        <span key={i} className={l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : ""}>
          {`${l}\n`}
        </span>
      ))}
      {lines.length > DIFF_MAX && `… ${lines.length - DIFF_MAX} more lines`}
    </pre>
  );
}

/** What the card itself says, in full, for the kinds that hold something to read. */
function Reader({ n, trails }: { n: SceneNode; trails: CallRecord[] }): ReactNode {
  const S = agentView().state;
  if (n.type === "turn") {
    const { session } = n;
    return (
      <>
        <Markdown text={n.text || "No prompt was reported"} className="reader" />
        {session && (
          <button type="button" className="chipbtn" onClick={() => void openSession(session)}>
            {`Open “${n.by}”`}
          </button>
        )}
      </>
    );
  }
  if (n.type === "answer") return <Markdown text={n.text || "No answer yet"} className="reader" />;
  if (n.type === "thought" || n.type === "marker") return <p className="reader">{n.text}</p>;
  if (n.type === "source") {
    // the last time it was read is what the agent knows of it
    const text = textOf(trails.findLast((t) => t.result)?.result?.text);
    const page = /^https?:/.test(n.url);
    return (
      <>
        {page && (
          <a className="chipbtn" href={n.url} target="_blank" rel="noopener noreferrer">
            Open the page
          </a>
        )}
        {!text ? (
          <p className="pending">
            {n.status === "pending" ? "Still being read." : "Nothing was recorded of what it said."}
          </p>
        ) : page ? (
          <Markdown text={text.slice(0, MAX * 3)} className="reader" />
        ) : (
          <pre className="reader">{text.slice(0, MAX * 3)}</pre>
        )}
      </>
    );
  }
  if (n.type === "query") {
    const q = S.queries.find((x) => x.id === n.id);
    if (!q?.results.length) return null;
    return (
      <section>
        <h4>Results</h4>
        <ul className="insp-links">
          {q.results.map((r) => (
            <li key={r.url}>
              <a href={r.url} target="_blank" rel="noopener noreferrer" onClick={(e) => sourceClick(e, r.url)}>
                {r.title || r.url}
              </a>
              {S.srcByUrl.get(r.url)?.read && <span className="muted">read</span>}
            </li>
          ))}
        </ul>
      </section>
    );
  }
  if (n.type === "changes")
    return n.files.map((f, i) => {
      const edits = S.work.filter(
        (w) => w.turn === n.turn && w.status === "done" && w.extra?.type === "diff" && w.extra.file === f.file,
      );
      return (
        <details key={f.file} open={i === 0} className="insp-file">
          <summary>
            {f.file} <span className="add">+{f.added}</span> <span className="del">−{f.removed}</span>
          </summary>
          {trailsFor(edits.map((w) => w.toolId)).map((t) => (
            <div key={t.id}>
              <Edit trail={t} />
              <button type="button" className="linkbtn" onClick={() => goTo(`w:${t.id}`)}>
                Go to this edit
              </button>
            </div>
          ))}
        </details>
      );
    });
  if (n.type === "next") {
    const { session } = n;
    return (
      <>
        {/^https?:\/\/\S+$/.test(n.detail) ? (
          <a className="chipbtn" href={n.detail} target="_blank" rel="noopener noreferrer">
            {n.detail.replace(/^https?:\/\//, "")}
          </a>
        ) : (
          n.detail && <p className="reader">{n.detail}</p>
        )}
        {session && (
          <button type="button" className="chipbtn" onClick={() => void openSession(session)}>
            Open the session
          </button>
        )}
      </>
    );
  }
  return null;
}

function Trail({ t, named }: { t: CallRecord; named: boolean }) {
  return (
    <section className="trail">
      {named && <h3>{t.id}</h3>}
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
  // folded away since it was picked: what stands for it now is not it
  if (!node || node.type === "colhead" || node.type === "fold") return null;
  const title = cardName(node);
  const raw = trails.map((t) => <Trail key={t.id} t={t} named={trails.length > 1} />);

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
        <Reader n={node} trails={trails} />
        <Sources n={node} />
        <Joined n={node} />
        <Facts n={node} />
        {node.type === "source" && raw.length > 0 ? (
          <details>
            <summary>How it was read</summary>
            {raw}
          </details>
        ) : (
          raw
        )}
      </div>
    </aside>
  );
}
