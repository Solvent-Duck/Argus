// The cards that make a turn read as a flow: what set it off, its answer, the files it changed, what it set going,
// and what is folded away. What a card does when pressed is in the canvas's click handler, by `data-toggle` and
// `data-session`, so pressing and dragging the canvas do not get mixed up.

import type { NextKind, SceneNode, TriggerKind } from "@argus/core";
import { Markdown } from "../chat/markdown.tsx";
import { Glyph, type GlyphName } from "./glyphs.tsx";
import { formatTokens } from "./NodeView.tsx";

type Node<T extends SceneNode["type"]> = Extract<SceneNode, { type: T }>;

const TRIGGER_GLYPH: Record<TriggerKind, GlyphName> = {
  you: "user",
  session: "agent",
  agent: "consult",
  background: "replay",
  ci: "code",
  schedule: "calendar",
  webhook: "link",
  event: "bell",
};
const NEXT_GLYPH: Record<NextKind, GlyphName> = {
  session: "agent",
  background: "replay",
  schedule: "calendar",
  message: "mail",
  pr: "code",
  push: "cloud",
  deploy: "cloud",
  workflow: "code",
  webhook: "link",
  waiting: "question",
};
const STATUS: Record<string, string> = {
  starting: "starting",
  running: "working",
  requires_action: "waiting for you",
  idle: "finished its turn",
  closed: "ended",
};

/** Where a source is: a site, or the folder a file is in (its last parts, which tell files of one name apart). */
export function whereIs(n: Node<"source">): string {
  if (!n.url.startsWith("file:")) return n.domain;
  const folder = n.url.slice(5).split("/").slice(0, -1);
  return folder.length > 3 ? `…/${folder.slice(-2).join("/")}` : folder.join("/") || "this folder";
}

/** The run in a line: who ran it, over how many turns, how long and at what cost. */
export function RunLine({ n }: { n: Node<"goal"> }) {
  const u = n.usage;
  const facts = [
    n.model,
    n.turns > 1 ? `${n.turns} turns` : "",
    n.elapsedMs != null ? `answered in ${(n.elapsedMs / 1000).toFixed(0)}s` : "",
    u.output > 0 ? `${formatTokens(u.output)} tokens out` : "",
    u.context > 0 ? `${formatTokens(u.context)} in context` : "",
    u.costUsd > 0 ? (u.costUsd >= 0.01 ? `$${u.costUsd.toFixed(2)}` : "<$0.01") : "",
  ].filter(Boolean);
  if (!n.prompt && !facts.length && n.turns) return null;
  return n.prompt || !facts.length ? (
    <div className="ask">{n.prompt || "Waiting for a run"}</div>
  ) : (
    <div className="meta">{facts.join("  ·  ")}</div>
  );
}

export function TriggerCard({ n }: { n: Node<"turn"> }) {
  return (
    <>
      <div className="top">
        <Glyph name={TRIGGER_GLYPH[n.trigger]} />
        {n.session ? (
          <button type="button" className="lbl linkbtn" data-session={n.session} title={`Open “${n.by}”`}>
            {n.by}
          </button>
        ) : (
          <span className="lbl">{n.by}</span>
        )}
        {n.many && (
          <button
            type="button"
            className="turn-n"
            data-toggle={`turn:${n.n}`}
            data-open={n.open}
            aria-expanded={n.open}
            title={n.open ? "Fold this turn" : "Open this turn"}
          >
            Turn {n.n} <span aria-hidden="true">{n.open ? "▾" : "▸"}</span>
          </button>
        )}
      </div>
      <div className="turntext" title={n.text} style={{ WebkitLineClamp: n.lines }}>
        {n.text || "No prompt was reported"}
      </div>
    </>
  );
}

export function AnswerCard({ n }: { n: Node<"answer"> }) {
  return (
    <>
      <div className="top">
        <Glyph name="chat" />
        <span className="lbl">{n.state === "done" ? "Answer" : n.text ? "So far" : "Working"}</span>
      </div>
      {n.text ? <Markdown text={n.text} className="answer-text" /> : <div className="sub">No answer yet</div>}
    </>
  );
}

const SHOWN = 8;
export function ChangesCard({ n }: { n: Node<"changes"> }) {
  const more = n.files.length - SHOWN;
  return (
    <>
      <div className="top">
        <Glyph name="effect" />
        <span className="lbl">{n.files.length === 1 ? "1 file changed" : `${n.files.length} files changed`}</span>
      </div>
      <ul className="files">
        {n.files.slice(0, SHOWN).map((f) => (
          <li key={f.file} title={f.file}>
            <span className="file">{f.file.split("/").slice(-2).join("/")}</span>
            {f.created && <span className="new">new</span>}
            <span className="add">+{f.added}</span>
            <span className="del">−{f.removed}</span>
          </li>
        ))}
        {more > 0 && <li className="more">{`and ${more} more`}</li>}
      </ul>
    </>
  );
}

export function NextCard({ n }: { n: Node<"next"> }) {
  const sub = [n.status ? (STATUS[n.status] ?? n.status) : "", n.detail].filter(Boolean).join(" · ");
  return (
    <>
      <div className="top">
        <Glyph name={NEXT_GLYPH[n.kind]} />
        <span className="lbl" title={n.label}>
          {n.label}
        </span>
        {n.count > 1 && <span className="count">×{n.count}</span>}
        {n.session && (
          <button type="button" className="linkbtn" data-session={n.session}>
            Open
          </button>
        )}
      </div>
      <div className="sub" title={sub}>
        {sub || NEXT_KIND[n.kind]}
      </div>
    </>
  );
}
const NEXT_KIND: Record<NextKind, string> = {
  session: "A session it started",
  background: "Started in the background",
  schedule: "Will run later",
  message: "To another agent",
  pr: "On GitHub",
  push: "Can start checks and deploys",
  deploy: "A deployment",
  workflow: "On GitHub Actions",
  webhook: "A request to another service",
  waiting: "It goes on once you answer",
};

export function FoldCard({ n }: { n: Node<"fold"> }) {
  return (
    <button type="button" className="fold-btn" data-toggle={n.toggle} data-open={n.open} aria-expanded={n.open}>
      <span className="lbl" title={n.label}>
        <span aria-hidden="true">{n.open ? "▾" : "▸"}</span> {n.label}
      </span>
      {n.detail && <span className="sub">{n.detail}</span>}
    </button>
  );
}
