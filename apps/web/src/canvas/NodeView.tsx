import type { CallKind, FrameInfo, SceneNode } from "@argus/core";
import { type CSSProperties, memo, useLayoutEffect, useRef } from "react";
import { resolveAgent } from "../chat/agents.ts";
import { formatBytes, useAttachmentUrl } from "../chat/attachments.tsx";
import { DeliverableCard } from "../deliverable/Deliverable.tsx";
import { api } from "../engine/api.ts";
import { selectAgent, setFrame } from "../engine/player.ts";
import { followAgent, get, set, useApp } from "../engine/store.ts";
import { VisualNode } from "../visuals/VisualNode.tsx";
import { Glyph, type GlyphName, toolkitGlyph } from "./glyphs.tsx";
import { CommonsCard, TerritoryHead } from "./TeamNodes.tsx";

export interface Point {
  x: number;
  y: number;
}

const PHASES = [
  ["gather", "Gather"],
  ["weigh", "Weigh"],
  ["conclude", "Conclude"],
] as const;

function classFor(n: SceneNode): string {
  switch (n.type) {
    case "goal":
      return "goalnode goal";
    case "query":
      return `query ${n.status}`;
    case "dot":
      return `dot${n.read ? " read" : ""}${n.gone ? " gone" : ""}`;
    case "source":
      return `source ${n.status}`;
    case "call":
      return `call${n.waiting ? " gate" : ""} k-${n.kind} ${LEGACY_CLASS[n.kind] ?? ""} ${n.status}${n.permission ? ` perm-${n.permission}` : ""}${n.scope && n.scope !== "main" ? " in-agent" : ""}${n.frame ? ` frame task-${n.frame.status}${n.frame.collapsed ? " collapsed" : ""}${n.frame.background ? " bg" : ""} depth-${Math.min(n.frame.depth, 3)}` : ""}`;
    case "turn":
      return `turnhead${n.current ? " current" : ""}`;
    case "marker":
      return `marker k-${n.kind}`;
    case "attachment":
      return `attachment k-${n.kind}`;
    case "figure":
      return `artifact ${n.trace.level === "untraced" ? "untraced" : n.trace.level === "seen" ? "seen" : ""}`;
    case "visual":
      return `artifact vis-node ${n.visual.kind} ${n.trace.summary?.level ?? ""}`;
    case "deliverable":
      return "artifact deliverable";
    case "territory":
      return `territory st-${n.status}`;
    default:
      return n.type;
  }
}

/** 640, 4.1k, 1.2M */
export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** The muted token count after a step's label. */
function Tok({ n }: { n: number | undefined }) {
  return n ? (
    <span className="tok" title={`${n.toLocaleString()} tokens`}>
      {formatTokens(n)} tok
    </span>
  ) : null;
}

/** compute and effect cards keep the mockup's notched and dashed shapes */
const LEGACY_CLASS: Partial<Record<CallKind, string>> = { compute: "transform", effect: "effect" };

export const CALL_GLYPH: Record<CallKind, GlyphName> = {
  compute: "transform",
  effect: "effect",
  integration: "integration",
  skill: "skill",
  agent: "agent",
  question: "question",
  plan: "plan",
  todo: "todo",
  resource: "source",
  consult: "consult",
  note: "doc",
  meta: "thought",
};

const connectorName = (server: string) => server.replace(/^claude[._ ]?ai[._ ]/i, "").replace(/[_-]+/g, " ");

/** Plan text for a small card: markdown markers dropped, lines kept. */
const plainPlan = (md: string) =>
  md
    .split("\n")
    .map((l) =>
      l
        .replace(/^\s*#{1,6}\s+/, "")
        .replace(/^\s*[-*•]\s+/, "• ")
        .replace(/\*\*|`/g, ""),
    )
    .filter((l) => l.trim())
    .join("\n");

function CallBody({ n }: { n: Extract<SceneNode, { type: "call" }> }) {
  const x = n.extra;
  const status =
    n.status === "pending"
      ? n.permission === "pending"
        ? "waiting for your approval"
        : n.elapsedS
          ? `running · ${n.elapsedS}s`
          : "running…"
      : n.out || n.detail;
  const badge = n.waiting ? (
    <span className="tag wait">waiting for you</span>
  ) : n.permission === "denied" ? (
    <span className="tag no">denied</span>
  ) : n.server && n.server !== "argus" ? (
    // an MCP or connector call keeps its server's name whatever kind a toolkit gives it
    <span className={`tag${n.kind === "effect" ? " fx" : ""}`} title={n.server}>
      {connectorName(n.server)}
    </span>
  ) : n.kind === "effect" ? (
    <span className="tag">changes files</span>
  ) : n.kind === "skill" ? (
    <span className="tag">skill</span>
  ) : n.kind === "agent" ? (
    <span className="tag">sub-agent</span>
  ) : n.permission === "allowed" ? (
    <span className="tag yes">approved</span>
  ) : null;
  return (
    <>
      <div className="top">
        <Glyph name={toolkitGlyph(n.icon) ?? CALL_GLYPH[n.kind]} />
        <span className="lbl" title={n.label}>
          {n.label}
        </span>
        {badge}
        <Tok n={n.tokens} />
        {n.hooks?.length ? <HookTicks hooks={n.hooks} /> : null}
      </div>
      {x?.type === "todos" && (
        <ul className="todos">
          {x.items.slice(0, 8).map((t, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: todo lists are replaced wholesale
            <li key={i} className={t.status}>
              {t.text}
            </li>
          ))}
          {x.items.length > 8 && <li className="more">+{x.items.length - 8} more</li>}
        </ul>
      )}
      {x?.type === "questions" &&
        x.questions.map((q) => (
          <div key={q.question} className="qa">
            <div className="qtext">{q.question}</div>
            <div className="qopts">
              {q.options.slice(0, 4).map((o) => {
                const picked = (x.answers?.[q.question] ?? "").split(", ").includes(o.label);
                return (
                  <span key={o.label} className={picked ? "on" : ""}>
                    {o.label}
                  </span>
                );
              })}
            </div>
          </div>
        ))}
      {x?.type === "plan" && (
        <div className={`plantext${x.approved === false ? " rejected" : ""}`}>{plainPlan(x.plan)}</div>
      )}
      {x?.type === "command" && <code className="cmd">{x.command}</code>}
      {x?.type === "consult" && (
        <>
          <div className="consult-q">{x.question}</div>
          {x.reply && <div className="consult-a">{x.reply}</div>}
          <ConsultOpen to={x.to} />
        </>
      )}
      {x?.type === "diff" && n.status !== "pending" ? (
        <div className="out">
          <span className="add">+{x.added}</span> <span className="del">−{x.removed}</span>{" "}
          {x.created ? "new file" : ""}
        </div>
      ) : (
        x?.type !== "questions" &&
        x?.type !== "consult" && (
          <div className="out" title={n.detail}>
            {status}
          </div>
        )
      )}
    </>
  );
}

/** One tick per hook that ran around the call: green when it passed, red when it failed, grey while running. */
function HookTicks({ hooks }: { hooks: NonNullable<Extract<SceneNode, { type: "call" }>["hooks"]> }) {
  return (
    <span className="hooks" title={hooks.map((h) => `${h.event} hook ${h.name}: ${h.outcome ?? "running"}`).join("\n")}>
      {hooks.map((h, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: hooks are positional
        <i key={i} className={h.outcome ?? "running"} />
      ))}
    </span>
  );
}

const seconds = (ms: number) =>
  ms >= 60_000 ? `${Math.round(ms / 60_000)}m` : `${Math.max(1, Math.round(ms / 1000))}s`;
const kTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n));
const TASK_TAG: Record<FrameInfo["status"], string> = {
  running: "running",
  completed: "done",
  failed: "failed",
  stopped: "stopped",
};

/**
 * A sub-agent as a frame: its card on top (what it was asked, what it is doing or found, its usage), with its own
 * work laid out below inside the frame's rect. The work is separate nodes; this draws the card and the outline.
 */
/** Opens the asked agent: following it on the team canvas, or switching the canvas to it. */
function ConsultOpen({ to }: { to: string }) {
  const who = resolveAgent(to);
  if (!who) return null;
  return (
    <button
      type="button"
      className="consult-open"
      onClick={(e) => {
        e.stopPropagation();
        if (get().view === "team") followAgent(who.id);
        else selectAgent(who.id);
      }}
    >
      Open {who.name}
    </button>
  );
}

function FrameBody({ n, frame }: { n: Extract<SceneNode, { type: "call" }>; frame: FrameInfo }) {
  const session = useApp((s) => s.session);
  const mode = useApp((s) => s.mode);
  const selectedAgent = useApp((s) => s.agent);
  // on the team canvas a frame belongs to its node's agent, not the one the composer addresses
  const agent = n.agent ?? selectedAgent;
  const live = mode === "live" && !!session && session.status !== "closed";
  const running = frame.status === "running";
  const u = frame.usage;
  const stats = [
    u?.toolUses ? `${u.toolUses} tool use${u.toolUses === 1 ? "" : "s"}` : "",
    u?.tokens ? `${kTokens(u.tokens)} tok` : "",
    u?.durationMs ? seconds(u.durationMs) : "",
  ].filter(Boolean);
  const line = running
    ? n.waiting
      ? "waiting for you"
      : frame.summary || (frame.lastTool ? `using ${frame.lastTool}` : "working…")
    : frame.summary || n.out || n.detail;
  const stop = async () => {
    if (!session || !frame.taskId) return;
    try {
      await api.stopTask(session.id, frame.taskId, agent);
    } catch (err) {
      set({ notice: `Could not stop that sub-agent: ${(err as Error).message}` });
    }
  };
  const keep = (e: { stopPropagation(): void }) => e.stopPropagation();
  return (
    <div className="frame-head">
      <div className="top">
        <Glyph name="agent" />
        <span className="lbl" title={n.label}>
          {n.label}
        </span>
        {frame.background && <span className="tag bg">background</span>}
        <span className={`tag task ${frame.status}`}>{TASK_TAG[frame.status]}</span>
      </div>
      <div className="out" title={line}>
        {line}
      </div>
      <div className="frame-meta">
        {frame.children > 0 && (
          <button
            type="button"
            className="frame-toggle"
            aria-expanded={!frame.collapsed}
            onPointerDown={keep}
            onClick={(e) => {
              e.stopPropagation();
              setFrame(n.ref ?? n.id, frame.collapsed);
            }}
            title={frame.collapsed ? "Show what this sub-agent did" : "Collapse to its card"}
          >
            {frame.collapsed ? "▸" : "▾"} {frame.children} step{frame.children === 1 ? "" : "s"}
          </button>
        )}
        {stats.length > 0 && <span className="frame-stats">{stats.join(" · ")}</span>}
        {live && running && frame.taskId && (
          <button
            type="button"
            className="frame-stop"
            onPointerDown={keep}
            onClick={(e) => {
              e.stopPropagation();
              void stop();
            }}
            title="Stop this sub-agent"
          >
            <Glyph name="stop" /> Stop
          </button>
        )}
      </div>
    </div>
  );
}

function AttachmentBody({ n }: { n: Extract<SceneNode, { type: "attachment" }> }) {
  const url = useAttachmentUrl({ id: n.attachmentId, mime: n.mime, data: n.data });
  return (
    <>
      {n.kind === "image" && url && <img className="att-thumb" src={url} alt={n.name} draggable={false} />}
      <div className="top">
        <Glyph name="attach" />
        <span className="lbl" title={n.name}>
          {n.name}
        </span>
      </div>
      <div className="out">
        {n.kind === "pdf" ? "PDF" : n.kind === "image" ? "image" : n.kind === "text" ? "text" : "file"} ·{" "}
        {formatBytes(n.bytes)}
      </div>
    </>
  );
}

function Body({ n }: { n: SceneNode }) {
  switch (n.type) {
    case "goal": {
      const pi = n.phase === "done" ? 3 : PHASES.findIndex(([p]) => p === n.phase);
      return (
        <>
          <div className="ask">{n.prompt || "Waiting for a run"}</div>
          <div className="meta">
            {PHASES.map(([p, label], i) => (
              <span key={p} className="phase-wrap">
                {i > 0 && <span className="sep">→</span>}
                <span className={`phase ${i === pi ? "on" : i < pi ? "past" : ""}`}>{label}</span>
              </span>
            ))}
            {n.elapsedMs != null && (
              <>
                <span className="sep">·</span>
                <span>answered in {(n.elapsedMs / 1000).toFixed(0)}s</span>
              </>
            )}
            {n.turns > 1 && (
              <>
                <span className="sep">·</span>
                <span>{n.turns} turns</span>
              </>
            )}
            {n.model && (
              <>
                <span className="sep">·</span>
                <span>{n.model}</span>
              </>
            )}
            {n.usage.output > 0 && (
              <>
                <span className="sep">·</span>
                <span title="Tokens the agent wrote, and the size of its context at the latest step">
                  {formatTokens(n.usage.output)} tokens out
                  {n.usage.context ? ` · ${formatTokens(n.usage.context)} in context` : ""}
                </span>
              </>
            )}
            {n.usage.costUsd > 0 && (
              <>
                <span className="sep">·</span>
                <span className="goal-cost" title="What the session has cost so far">
                  {n.usage.costUsd >= 0.01 ? `$${n.usage.costUsd.toFixed(2)}` : "<$0.01"}
                </span>
              </>
            )}
          </div>
        </>
      );
    }
    case "colhead":
      return <>{n.label}</>;
    case "turn":
      return (
        <>
          <span className="chip">Turn {n.n}</span>
          <span className="turntext" title={n.text}>
            {n.text}
          </span>
        </>
      );
    case "query":
      return (
        <>
          <Glyph name="query" />
          <span className="q" title={n.label}>
            {n.label}
          </span>
        </>
      );
    case "qcount":
      return (
        <>
          {n.results ? `${n.summary || `${n.results} results`} · ${n.read} read` : n.summary || "no results"}
          {n.tokens ? ` · ${formatTokens(n.tokens)} tok` : ""}
        </>
      );
    case "dot":
      return null;
    case "source":
      return (
        <>
          <div className="top">
            <Glyph name="source" />
            <span>{n.domain}</span>
            {n.origin && <span className="origin">via {n.origin}</span>}
            <Tok n={n.tokens} />
          </div>
          <div className="title" title={n.title}>
            {n.title}
          </div>
        </>
      );
    case "extract":
      return (
        <>
          <Glyph name="extract" />
          <span>{n.text}</span>
        </>
      );
    case "choice": {
      const { counts: c, n: total, independent } = n.tally;
      return (
        <>
          <div className="claim">
            <Glyph name="choice" />
            <span>{n.text}</span>
          </div>
          <div className="tally" role="img" aria-label={`${c.support} support, ${c.mixed} mixed, ${c.dispute} dispute`}>
            {total > 0 && (
              <>
                <i className="y" style={{ flexGrow: c.support }} />
                <i className="m" style={{ flexGrow: c.mixed }} />
                <i className="n" style={{ flexGrow: c.dispute }} />
              </>
            )}
          </div>
          <div className="tallytext">
            <span className="ty">
              <b>{c.support}</b> yes
            </span>
            <span className="tm">
              <b>{c.mixed}</b> mixed
            </span>
            <span className="tn">
              <b>{c.dispute}</b> no
            </span>
            <span>
              {total} sources · {independent} independent
            </span>
          </div>
        </>
      );
    }
    case "call":
      return n.frame ? <FrameBody n={n} frame={n.frame} /> : <CallBody n={n} />;
    case "marker":
      return <span className="marker-text">{n.text}</span>;
    case "attachment":
      return <AttachmentBody n={n} />;
    case "figure":
      return (
        <>
          <div className="label">
            <Glyph name="artifact" />
            <span>{n.label}</span>
          </div>
          <div className="value" title={n.value}>
            {n.value}
          </div>
          <div className="trace">{n.trace.text}</div>
        </>
      );
    case "visual":
      return <VisualNode n={n} />;
    case "deliverable":
      return <DeliverableCard n={n} />;
    case "territory":
      return <TerritoryHead n={n} />;
    case "commons":
      return <CommonsCard n={n} />;
    case "thought":
      return n.fresh ? (
        <div className="bubble">
          {n.text.length > 170 ? `${n.text.slice(0, 169).trimEnd()}…` : n.text}
          {n.tokens ? <div className="tok">{formatTokens(n.tokens)} tok</div> : null}
        </div>
      ) : (
        <>
          <div className="mark" />
          <div className="full">
            {n.text}
            {n.tokens ? <div className="tok">{formatTokens(n.tokens)} tokens</div> : null}
          </div>
        </>
      );
  }
}

interface Props {
  node: SceneNode;
  /** set only on first appearance during playback: where to grow in from */
  enterFrom: Point | null;
  hl: boolean;
  selected: boolean;
  /** on the team canvas, another agent is shown solo */
  dim?: boolean;
}

export const NodeView = memo(function NodeView({ node: n, enterFrom, hl, selected, dim }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const target = `translate(${n.x}px,${n.y}px)`;

  // Grow in from the thing that produced this node, then settle at its slot.
  // Later moves animate through the CSS transition on transform.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on mount only
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !enterFrom) return;
    el.style.transition = "none";
    el.style.transform = `translate(${enterFrom.x}px,${enterFrom.y}px) scale(.6)`;
    el.classList.add("enter");
    void el.offsetWidth;
    el.style.transition = "";
    const id = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        el.classList.remove("enter");
        el.style.transform = target;
      }),
    );
    return () => cancelAnimationFrame(id);
  }, []);

  const sized =
    n.type === "dot" ||
    n.type === "query" ||
    n.type === "call" ||
    n.type === "turn" ||
    n.type === "visual" ||
    n.type === "deliverable" ||
    n.type === "figure" ||
    n.type === "attachment" ||
    n.type === "marker" ||
    n.type === "territory" ||
    n.type === "commons";
  return (
    <div
      ref={ref}
      className={`node ${classFor(n)}${hl ? " hl" : ""}${selected ? " selected" : ""}${dim ? " dim" : ""}`}
      data-id={n.id}
      data-agent={n.agent}
      title={n.type === "dot" ? n.title : undefined}
      style={
        {
          transform: target,
          width: n.w ? n.w : undefined,
          height: sized ? n.h : undefined,
          ...(n.type === "territory" ? { "--territory": n.color } : {}),
        } as CSSProperties
      }
    >
      <Body n={n} />
    </div>
  );
});
