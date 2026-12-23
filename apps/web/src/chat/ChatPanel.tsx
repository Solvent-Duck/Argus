// The chat panel: the agent bar, one shared thread for every agent in the session, and the composer.
// Sub-agent runs (and, once agents can ask each other, consults) appear as nested threads, collapsed by default.

import type { AgentProfile, ChatItem, Control, Work } from "@argus/core";
import { isAsk, promptTitle, unwrapPrompt } from "@argus/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { Glyph } from "../canvas/glyphs.tsx";
import { CALL_GLYPH } from "../canvas/NodeView.tsx";
import { api } from "../engine/api.ts";
import { goTo } from "../engine/goto.ts";
import { selectAgent, workspace } from "../engine/player.ts";
import { newChat, selectRun } from "../engine/runs.ts";
import { set, setHighlight, useApp } from "../engine/store.ts";
import { AgentBar, Avatar } from "./AgentBar.tsx";
import { Answer } from "./Answer.tsx";
import { agentName, agentStatus, resolveAgent, useRoster } from "./agents.ts";
import { AttachmentChip } from "./attachments.tsx";
import { Composer } from "./Composer.tsx";
import { ControlCard } from "./ControlCard.tsx";
import { Notice, PanelHead } from "./Panel.tsx";
import { SessionList } from "./SessionList.tsx";
import { leadingCommand } from "./slash.ts";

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
  for (const id of workspace.agentIds()) {
    const S = workspace.peek(id).state;
    // a turn taken to answer a consult nests under the consult, sub-agents and all
    const answering = new Set(S.threads.values());
    for (const w of S.work)
      if ((w.kind === "agent" || w.kind === "consult") && w.scope === "main" && !answering.has(w.turn))
        rows.push({ agent: id, t: w.t, key: `${id}:${w.id}`, kind: "nested", work: w });
  }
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
  const target = consult ? resolveAgent(consult.to, roster) : undefined;
  // a background sub-agent's call returns at once; its task says whether it is still working
  const task = consult ? undefined : workspace.peek(agent).state.tasks.get(work.toolId);
  const status = task
    ? {
        running: task.background ? "working in background" : "working",
        completed: "done",
        failed: "failed",
        stopped: "stopped",
      }[task.status]
    : work.status === "pending"
      ? "working"
      : work.status === "failed"
        ? "failed"
        : "done";
  const show = (nodeId: string) => {
    selectAgent(agent);
    goTo(nodeId);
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

export function ChatPanel({ shown }: { shown: boolean }) {
  const view = useApp((s) => s.view);
  const rev = useApp((s) => s.rev);
  const mode = useApp((s) => s.mode);
  const bridge = useApp((s) => s.bridge);
  const runs = useApp((s) => s.runs);
  const runId = useApp((s) => s.runId);
  const session = useApp((s) => s.session);
  const watching = useApp((s) => s.watching);
  const asked = useApp((s) => s.asks);
  const asks = watching && mode === "live" ? asked : [];
  const highlight = useApp((s) => s.highlight);
  const partial = useApp((s) => s.partial);
  const sheetOpen = useApp((s) => s.sheetOpen);
  const sessionsOpen = useApp((s) => s.sessionsOpen);
  const { agents: roster } = useRoster();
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
    if (ans && mode !== "live") log.scrollTop = Math.max(0, ans.offsetTop - log.offsetTop - 80);
    else log.scrollTop = log.scrollHeight;
  }, [rows, asked, sheetOpen, shown]);

  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") set({ sheetOpen: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheetOpen]);

  const controlOf = (agent: string, id: string): Control | undefined => workspace.peek(agent).state.controls.get(id);

  // beside the fleet nothing else says which session this is
  const first = rows.find((r) => r.kind === "chat" && r.item.kind === "user");
  const about = first?.kind === "chat" && first.item.kind === "user" ? promptTitle(first.item.text, 90) : "";

  const waiting = asks.length > 0 || workspace.agentIds().some((id) => agentStatus(id).status === "requires_action");
  const peek = waiting ? "Waiting for your answer" : working.length ? "Working…" : peekOf(rows);

  return (
    <>
      {sheetOpen && <div className="sheet-backdrop" aria-hidden="true" onClick={() => set({ sheetOpen: false })} />}
      <aside id="chat" data-sheet={sheetOpen ? "open" : "closed"} hidden={!shown}>
        <PanelHead controls="log">
          <select id="runsel" aria-label="Run" value={runId} onChange={(e) => void selectRun(e.target.value)}>
            {runs.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
          <span className="chatmeta">
            {!bridge
              ? "recorded run"
              : watching && mode === "live"
                ? "watching, started outside Argus"
                : live
                  ? STATUS_LABEL[session.status]
                  : bridge.runtime === "fake"
                    ? "fake runtime"
                    : "local bridge"}
            {bridge && (
              <button
                type="button"
                className="linkbtn"
                aria-expanded={sessionsOpen}
                onClick={() => set({ sessionsOpen: !sessionsOpen })}
              >
                Sessions
              </button>
            )}
            {bridge && runId !== "new" && (
              <button
                type="button"
                className="linkbtn"
                onClick={() => void newChat()}
                title={
                  live && busy
                    ? "Start another conversation. This one keeps working; the Fleet shows it."
                    : "Start another conversation"
                }
              >
                New chat
              </button>
            )}
          </span>
        </PanelHead>
        {view === "fleet" && about && (
          <p className="chat-about">
            Talking to <b>{about}</b>
          </p>
        )}
        {sessionsOpen && <SessionList />}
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
                  <UserText text={m.text} />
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
                  <UserText text={m.text} />
                  {m.attachments && (
                    <span className="msg-files">
                      {m.attachments.map((a) => (
                        <AttachmentChip key={a.id} a={a} />
                      ))}
                    </span>
                  )}
                  <span className="queued-meta">
                    {m.reason === "capacity" ? "Waiting for a free slot" : "Queued"}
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
            if (m.kind === "marker")
              return (
                <div key={r.key} className="msg-marker">
                  <span>{m.text}</span>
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
          {watching &&
            asks.map((w) => (
              <div key={`${w.id} ${w.text}`} className="row-agent">
                <ControlCard control={w.control} of={{ id: watching, live: isAsk(w.id) }} />
                {!isAsk(w.id) && <p className="muted">Answer it where the session runs.</p>}
              </div>
            ))}
          {errors.map(({ id, e }) => (
            <p key={id} className="note error">
              {multi ? `${agentName(id, roster)}: ` : ""}
              {e}
            </p>
          ))}
          {partial && live && (
            <div className="row-agent typing-answer" aria-live="off">
              {multi && <Speaker agent={partial.agent} roster={roster} />}
              <Answer text={partial.text} highlight={null} />
            </div>
          )}
          {working
            .filter((id) => !(partial && live && partial.agent === id))
            .map((id) => (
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
          <RateLimitNote />
          {shown && <Notice />}
        </div>
        <Composer />
      </aside>
    </>
  );
}

/** A banner when the account is near or over a usage limit, from the agent's latest rate_limit_event. */
function RateLimitNote() {
  useApp((s) => s.rev);
  const agent = useApp((s) => s.agent);
  const r = workspace.peek(agent).state.rateLimit;
  if (!r || r.status === "allowed") return null;
  const at = r.resetsAt
    ? new Date(r.resetsAt * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : "";
  const pct =
    r.utilization !== undefined ? ` (${Math.round(r.utilization * (r.utilization <= 1 ? 100 : 1))}% used)` : "";
  return (
    <p className={`note ratelimit ${r.status}`} role="status">
      {r.status === "rejected"
        ? `Usage limit reached${at ? `; it resets at ${at}` : ""}. Claude will continue once it does.`
        : `Close to the usage limit${pct}${at ? `; it resets at ${at}` : ""}.`}
    </p>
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

/** A user message, with a leading slash command (a skill or command it runs) shown as a chip. */
/** What the person wrote. What a provider wrapped around it (reminders, events) is there to open, not in the way. */
function UserText({ text }: { text: string }) {
  const said = unwrapPrompt(text);
  if (said !== text.trim())
    return (
      <>
        {said || <span className="muted">{promptTitle(text)}</span>}
        <details className="msg-sent">
          <summary>As it was sent</summary>
          <pre>{text}</pre>
        </details>
      </>
    );
  const cmd = leadingCommand(text);
  if (!cmd) return <>{text}</>;
  return (
    <>
      <span className="cmd-chip">
        <Glyph name="skill" />/{cmd.name}
      </span>
      {cmd.rest && ` ${cmd.rest}`}
    </>
  );
}
