import type { Control } from "@argus/core";
import { type FormEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { Glyph } from "../canvas/glyphs.tsx";
import { api } from "../engine/api.ts";
import { timeline } from "../engine/player.ts";
import { set, setHighlight, useApp } from "../engine/store.ts";
import { type Paragraph, parseAnswer } from "./answer.ts";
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

const ControlItem = ({ control }: { control: Control | undefined }) =>
  control ? <ControlCard control={control} /> : null;

const STATUS_LABEL = {
  starting: "starting",
  running: "working",
  requires_action: "waiting on you",
  idle: "ready",
  closed: "ended",
} as const;

export function ChatPanel() {
  useApp((s) => s.rev);
  const playing = useApp((s) => s.playing);
  const mode = useApp((s) => s.mode);
  const bridge = useApp((s) => s.bridge);
  const session = useApp((s) => s.session);
  const highlight = useApp((s) => s.highlight);
  const notice = useApp((s) => s.notice);
  const logRef = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [sending, setSending] = useState(false);

  const S = timeline.state;
  const chatKey = `${S.chat.map((m) => `${m.kind}:${"text" in m ? m.text.length : m.id}`).join("|")}|${S.phase}`;

  // While working, stay pinned to the newest line; once answered, bring the answer into view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: chatKey captures every content change
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const ans = log.querySelector<HTMLElement>(".msg-answer");
    if (ans && !playing && mode !== "live") log.scrollTop = Math.max(0, ans.offsetTop - log.offsetTop - 80);
    else log.scrollTop = log.scrollHeight;
  }, [chatKey]);

  // Attached to an open session: messages continue it. Otherwise the composer starts a new one.
  const live = mode === "live" && !!session && session.status !== "closed";
  const busy =
    live && (session.status === "running" || session.status === "requires_action" || session.status === "starting");
  const canType = !!bridge && !sending;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = q.trim();
    if (!text || !canType) return;
    setSending(true);
    try {
      if (live && session) await api.send(session.id, text, "next");
      else await api.startSession(text);
      setQ("");
    } catch (err) {
      set({ notice: `The bridge could not send that: ${(err as Error).message}` });
    } finally {
      setSending(false);
    }
  };
  const stop = async () => {
    if (!session) return;
    try {
      await api.interrupt(session.id);
    } catch (err) {
      set({ notice: `Could not stop the agent: ${(err as Error).message}` });
    }
  };
  const newSession = async () => {
    if (!session) return;
    try {
      await api.close(session.id);
    } catch (err) {
      set({ notice: `Could not end the session: ${(err as Error).message}` });
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <aside id="chat">
      <header>
        <h1>Chat</h1>
        <span className="chatmeta">
          {!bridge
            ? "recorded run"
            : live
              ? STATUS_LABEL[session.status]
              : bridge.runtime === "fake"
                ? "fake runtime"
                : "local bridge"}
          {live && !busy && (
            <button type="button" className="linkbtn" onClick={() => void newSession()}>
              New session
            </button>
          )}
        </span>
      </header>
      <div id="log" ref={logRef} aria-live="polite" onMouseLeave={() => setHighlight(null)}>
        {S.chat.map((m, i) =>
          m.kind === "user" ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: chat is append-only
            <div key={i} className="msg-user">
              {m.text}
            </div>
          ) : m.kind === "text" ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: chat is append-only
            <div key={i} className="msg-status">
              <Glyph name="thought" />
              <span>{m.text.length > 140 ? `${m.text.slice(0, 139).trimEnd()}…` : m.text}</span>
            </div>
          ) : m.kind === "control" ? (
            <ControlItem key={m.id} control={S.controls.get(m.id)} />
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: chat is append-only
            <Answer key={i} text={m.text} highlight={highlight} />
          ),
        )}
        {S.error && <p className="note error">{S.error}</p>}
        {S.chat.length > 0 && S.phase !== "done" && session?.status !== "requires_action" && (
          <div className="typing" role="status" aria-label="Working">
            <i />
            <i />
            <i />
          </div>
        )}
        {S.phase === "done" && mode !== "live" && (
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
      <form id="ask" onSubmit={submit}>
        <textarea
          id="q"
          rows={1}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKey}
          placeholder={
            !bridge
              ? "Start the local bridge to ask your own question"
              : busy
                ? "Queue a follow-up for when Claude finishes"
                : live
                  ? "Reply to Claude"
                  : "Ask Claude anything"
          }
          disabled={!canType}
          aria-label="Question"
        />
        {busy && (
          <button id="stop" type="button" onClick={() => void stop()} aria-label="Stop the agent">
            <Glyph name="stop" />
          </button>
        )}
        <button id="send" type="submit" disabled={!canType || !q.trim()}>
          {busy ? "Queue" : live ? "Send" : "Ask"}
        </button>
      </form>
    </aside>
  );
}
