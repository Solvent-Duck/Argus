// The chat panel: the agent bar, one shared thread for every agent in the session, and the composer.
// Sub-agent runs (and, once agents can ask each other, consults) appear as nested threads, collapsed by default.

import type { AgentProfile, ChatItem, Control, Work } from "@argus/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { Glyph } from "../canvas/glyphs.tsx";
import { CALL_GLYPH } from "../canvas/NodeView.tsx";
import { api } from "../engine/api.ts";
import { selectAgent, workspace } from "../engine/player.ts";
import { newChat } from "../engine/runs.ts";
import { set, setHighlight, useApp } from "../engine/store.ts";
import { AgentBar, Avatar } from "./AgentBar.tsx";
import { agentName, agentStatus, useRoster } from "./agents.ts";
import { type Paragraph, parseAnswer } from "./answer.ts";
import { AttachmentChip } from "./attachments.tsx";
import { Composer } from "./Composer.tsx";
import { ControlCard } from "./ControlCard.tsx";

function Answer({ text, highlight }: { text: string; highlight: ReadonlySet<string> | null }) {
  const paras = useMemo<Paragraph[]>(() => parseAnswer(text), [text]);
  return (
    <div className="msg-answer">
      {paras.map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs are positional and never reorder
        <p key={i}>
          {p.map((s, j) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: sentences are positional and never reorder
              key={j}
              className={`sent${s.urls.length ? " linked" : ""}${highlight && s.urls.some((u) => highlight.has(u)) ? " hl" : ""}`}
              onMouseEnter={() => setHighlight(s.urls.length ? s.urls : null)}
            >
              {s.parts.map((part, k) =>
                part.kind === "cite" ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: inline parts are positional
                  <a key={k} className="cite" href={part.url} target="_blank" rel="noopener noreferrer">
                    {part.label}
                  </a>
                ) : part.kind === "strong" ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: inline parts are positional
                  <strong key={k}>{part.text}</strong>
                ) : (
                  part.text
                ),
              )}{" "}
            </span>
          ))}
        </p>
      ))}
    </div>
  );
}

/** A row in the shared thread: a chat item, or a nested thread for a sub-agent run or a consult. */
type Row = { agent: string; t: number; key: string } & (
  | { kind: "chat"; item: ChatItem }
  | { kind: "nested"; work: Work }
);

const STATUS_LABEL = {
  starting: "starting",
  running: "working",
  requires_action: "waiting on you",
  idle: "ready",
  closed: "ended",
} as const;

/** Every agent's chat and nested threads, in time order. */
function buildRows(): Row[] {
  const rows: Row[] = workspace
    .thread()
    .map((x, i) => ({ agent: x.agent, t: x.item.t, key: `${x.agent}:${i}`, kind: "chat", item: x.item }));
  for (const id of workspace.agentIds())
    for (const w of workspace.peek(id).state.work)
      if ((w.kind === "agent" || w.kind === "consult") && w.scope === "main")
        rows.push({ agent: id, t: w.t, key: `${id}:${w.id}`, kind: "nested", work: w });
  return rows.sort((a, b) => a.t - b.t);
}

function Speaker({ agent, roster }: { agent: string; roster: AgentProfile[] }) {
  const a = roster.find((x) => x.id === agent);
  if (!a) return null;
  return (
    <div className="speaker">
      <Avatar agent={a} size={18} />
      <span style={{ color: a.color }}>{a.name}</span>
    </div>
  );
}

/** Steps a sub-agent took, from its scoped work on the agent's canvas. */
function nestedSteps(
  agent: string,
  scope: string,
): { id: string; glyph: Parameters<typeof Glyph>[0]["name"]; label: string; summary: string }[] {
  const S = workspace.peek(agent).state;
  const steps = [
    ...S.queries
      .filter((q) => q.scope === scope)
      .map((q) => ({ id: q.id, t: q.t, glyph: "query" as const, label: q.label, summary: q.summary })),
    ...S.sources
      .filter((s) => s.scope === scope)
      .map((s) => ({ id: s.id, t: s.t ?? 0, glyph: "source" as const, label: s.title, summary: s.domain })),
    ...S.work
      .filter((w) => w.scope === scope)
      .map((w) => ({ id: w.id, t: w.t, glyph: CALL_GLYPH[w.kind], label: w.label, summary: w.out })),
  ];
  return steps.sort((a, b) => a.t - b.t);
}

function NestedThread({ agent, work, roster }: { agent: string; work: Work; roster: AgentProfile[] }) {
  const [open, setOpen] = useState(false);
  const consult = work.extra?.type === "consult" ? work.extra : null;
  const steps = consult ? [] : nestedSteps(agent, work.toolId);
  const target = consult ? roster.find((a) => a.id === consult.to) : undefined;
  const status = work.status === "pending" ? "working" : work.status === "failed" ? "failed" : "done";
  const show = (nodeId: string) => {
    selectAgent(agent);
    set({ selected: nodeId, follow: false });
  };
  return (
    <div className={`nested${open ? " open" : ""}`}>
      <button type="button" className="nested-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <svg className="caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M3.5 2 6.5 5 3.5 8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        <Glyph name={consult ? "consult" : "agent"} />
        <span className="nested-title">
          {consult ? (
            <>
              Asked <b>{target?.name ?? consult.to}</b>: {consult.question}
            </>
          ) : (
            work.label
          )}
        </span>
        <span className="nested-meta">
          {!consult && `${steps.length} step${steps.length === 1 ? "" : "s"} · `}
          {status}
        </span>
      </button>
      {open && (
        <div className="nested-body">
          {consult ? (
            <>
              <p className="nested-q">{consult.question}</p>
              {consult.reply ? (
                <p className="nested-reply">{consult.reply}</p>
              ) : (
                <p className="note">Waiting for {target?.name ?? "the other agent"}.</p>
              )}
              {target && (
                <button type="button" className="linkbtn" onClick={() => selectAgent(target.id)}>
                  Open {target.name}'s canvas
                </button>
              )}
            </>
          ) : (
            <>
              <ol className="nested-steps">
                {steps.map((s) => (
                  <li key={s.id}>
                    <button type="button" onClick={() => show(s.id)} title="Show on the canvas">
                      <Glyph name={s.glyph} />
                      <span className="step-label">{s.label}</span>
                      {s.summary && <span className="step-summary">{s.summary}</span>}
                    </button>
                  </li>
                ))}
                {!steps.length && <li className="note">No steps yet.</li>}
              </ol>
              {work.out && <p className="nested-reply">{work.out}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function ChatPanel() {
  const rev = useApp((s) => s.rev);
  const playing = useApp((s) => s.playing);
  const mode = useApp((s) => s.mode);
  const bridge = useApp((s) => s.bridge);
  const runId = useApp((s) => s.runId);
  const session = useApp((s) => s.session);
  const highlight = useApp((s) => s.highlight);
  const notice = useApp((s) => s.notice);
  const sheetOpen = useApp((s) => s.sheetOpen);
  const { agents: roster } = useRoster();
  const drag = useRef<number | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: rev covers every change to the workspace
  const rows = useMemo(buildRows, [rev]);
  const multi = workspace.roster.length > 1;
  const live = mode === "live" && !!session && session.status !== "closed";
  const busy =
    live && (session.status === "running" || session.status === "requires_action" || session.status === "starting");
  const working = workspace.agentIds().filter((id) => {
    const S = workspace.peek(id).state;
    return S.chat.length > 0 && S.phase !== "done" && agentStatus(id).status !== "requires_action";
  });
  const errors = workspace.agentIds().flatMap((id) => {
    const e = workspace.peek(id).state.error;
    return e ? [{ id, e }] : [];
  });
  const done = workspace.agentIds().length > 0 && working.length === 0 && rows.length > 0;

  // While working, stay pinned to the newest line; once answered, bring the answer into view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: rows change with every update
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const answers = log.querySelectorAll<HTMLElement>(".msg-answer");
    const ans = answers[answers.length - 1];
    if (ans && !playing && mode !== "live") log.scrollTop = Math.max(0, ans.offsetTop - log.offsetTop - 80);
    else log.scrollTop = log.scrollHeight;
  }, [rows, sheetOpen]);

  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") set({ sheetOpen: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheetOpen]);

  const controlOf = (agent: string, id: string): Control | undefined => workspace.peek(agent).state.controls.get(id);

  const waiting = workspace.agentIds().some((id) => agentStatus(id).status === "requires_action");
  const peek = waiting ? "Waiting for your answer" : working.length ? "Working…" : peekOf(rows);

  return (
    <>
      {sheetOpen && <div className="sheet-backdrop" aria-hidden="true" onClick={() => set({ sheetOpen: false })} />}
      <aside id="chat" data-sheet={sheetOpen ? "open" : "closed"}>
        <header
          // on phones, drag the header up to open the sheet and down to close it
          onPointerDown={(e) => {
            drag.current = e.clientY;
          }}
          onPointerUp={(e) => {
            const from = drag.current;
            drag.current = null;
            if (from === null) return;
            const dy = e.clientY - from;
            if (dy < -30) set({ sheetOpen: true });
            else if (dy > 30) set({ sheetOpen: false });
          }}
        >
          <button
            type="button"
            className="sheet-handle"
            aria-expanded={sheetOpen}
            aria-controls="log"
            aria-label={sheetOpen ? "Collapse the chat" : "Expand the chat"}
            onClick={() => set({ sheetOpen: !sheetOpen })}
          />
          <h1>Chat</h1>
          <span className="chatmeta">
            {!bridge
              ? "recorded run"
              : live
                ? STATUS_LABEL[session.status]
                : bridge.runtime === "fake"
                  ? "fake runtime"
                  : "local bridge"}
            {bridge && !(live && busy) && runId !== "new" && (
              <button type="button" className="linkbtn" onClick={() => void newChat()}>
                New chat
              </button>
            )}
          </span>
        </header>
        {peek && (
          <button
            type="button"
            className={`sheet-peek${waiting ? " waiting" : ""}`}
            onClick={() => set({ sheetOpen: true })}
          >
            {peek}
          </button>
        )}
        <AgentBar />
        <div id="log" ref={logRef} aria-live="polite" onMouseLeave={() => setHighlight(null)}>
          {rows.map((r) => {
            if (r.kind === "nested")
              return (
                <div key={r.key} className="row-agent">
                  {multi && <Speaker agent={r.agent} roster={roster} />}
                  <NestedThread agent={r.agent} work={r.work} roster={roster} />
                </div>
              );
            const m = r.item;
            if (m.kind === "user")
              return (
                <div key={r.key} className="msg-user">
                  {multi && <span className="msg-to">to {agentName(r.agent, roster)}</span>}
                  {m.text}
                  {m.attachments && (
                    <span className="msg-files">
                      {m.attachments.map((a) => (
                        <AttachmentChip key={a.id} a={a} />
                      ))}
                    </span>
                  )}
                </div>
              );
            if (m.kind === "queued")
              return (
                <div key={r.key} className="msg-user queued">
                  {multi && <span className="msg-to">to {agentName(r.agent, roster)}</span>}
                  {m.text}
                  {m.attachments && (
                    <span className="msg-files">
                      {m.attachments.map((a) => (
                        <AttachmentChip key={a.id} a={a} />
                      ))}
                    </span>
                  )}
                  <span className="queued-meta">
                    Queued
                    {live && session && (
                      <button
                        type="button"
                        className="linkbtn"
                        onClick={() =>
                          void api
                            .cancelQueued(session.id, m.id)
                            .catch((err) => set({ notice: `Could not withdraw it: ${(err as Error).message}` }))
                        }
                      >
                        Cancel
                      </button>
                    )}
                  </span>
                </div>
              );
            if (m.kind === "text")
              return (
                <div key={r.key} className="msg-status">
                  {multi ? (
                    <Avatar
                      agent={roster.find((a) => a.id === r.agent) ?? { name: r.agent, color: "#9aa3ae" }}
                      size={14}
                    />
                  ) : (
                    <Glyph name="thought" />
                  )}
                  <span>{m.text.length > 140 ? `${m.text.slice(0, 139).trimEnd()}…` : m.text}</span>
                </div>
              );
            if (m.kind === "control") {
              const c = controlOf(r.agent, m.id);
              return c ? (
                <div key={r.key} className="row-agent">
                  {multi && <Speaker agent={r.agent} roster={roster} />}
                  <ControlCard control={c} />
                </div>
              ) : null;
            }
            return (
              <div key={r.key} className="row-agent">
                {multi && <Speaker agent={r.agent} roster={roster} />}
                <Answer text={m.text} highlight={highlight} />
              </div>
            );
          })}
          {errors.map(({ id, e }) => (
            <p key={id} className="note error">
              {multi ? `${agentName(id, roster)}: ` : ""}
              {e}
            </p>
          ))}
          {working.map((id) => (
            <div key={id} className="typing-row" role="status" aria-label={`${agentName(id, roster)} is working`}>
              {multi && <span className="typing-who">{agentName(id, roster)}</span>}
              <span className="typing">
                <i />
                <i />
                <i />
              </span>
            </div>
          ))}
          {done && mode !== "live" && (
            <p className="note">
              Point at a sentence to see where it came from on the canvas. Point at a card to find the sentences it fed.
            </p>
          )}
          {notice && (
            <p className="note error" role="alert">
              {notice}{" "}
              <button type="button" className="linkbtn" onClick={() => set({ notice: null })}>
                Dismiss
              </button>
            </p>
          )}
        </div>
        <Composer />
      </aside>
    </>
  );
}

/** One line for the collapsed sheet: the latest thing said in the thread. */
function peekOf(rows: Row[]): string {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r?.kind !== "chat") continue;
    const m = r.item;
    if (m.kind !== "text" && m.kind !== "answer" && m.kind !== "user") continue;
    const line =
      m.text
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/[*_`#>]/g, "")
        .split(/\n+/)
        .map((l) => l.trim())
        .find(Boolean) ?? "";
    return m.kind === "user" ? `You: ${line}` : line;
  }
  return "";
}
