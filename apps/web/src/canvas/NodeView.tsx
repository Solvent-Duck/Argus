import type { SceneNode } from "@argus/core";
import { memo, useLayoutEffect, useRef } from "react";
import { VisualNode } from "../visuals/VisualNode.tsx";
import { Glyph } from "./glyphs.tsx";

export interface Point {
  x: number;
  y: number;
}

const PHASES = [
  ["gather", "Gather"],
  ["weigh", "Weigh"],
  ["conclude", "Conclude"],
] as const;

/** A key figure is a single line in a card of fixed width: shrink long values to fit instead of wrapping into the next card. */
function figureFontSize(value: string): number {
  return Math.max(12, Math.min(24, Math.floor(206 / (value.length * 0.6))));
}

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
    case "work":
      return `${n.kind} ${n.status}`;
    case "figure":
      return `artifact ${n.trace.level === "untraced" ? "untraced" : n.trace.level === "seen" ? "seen" : ""}`;
    case "visual":
      return `artifact vis-node ${n.visual.kind} ${n.trace.summary?.level ?? ""}`;
    default:
      return n.type;
  }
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
            {n.model && (
              <>
                <span className="sep">·</span>
                <span>{n.model}</span>
              </>
            )}
          </div>
        </>
      );
    }
    case "colhead":
      return <>{n.label}</>;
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
          {n.results} results · {n.read} read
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
    case "work":
      return (
        <>
          <div className="top">
            <Glyph name={n.kind} />
            <span>{n.label}</span>
            {n.kind === "effect" && <span className="tag">changes files</span>}
          </div>
          <div className="out" title={n.detail}>
            {n.status === "pending" ? "running…" : n.out || n.detail}
          </div>
        </>
      );
    case "figure":
      return (
        <>
          <div className="label">
            <Glyph name="artifact" />
            <span>{n.label}</span>
          </div>
          <div className="value" title={n.value} style={{ fontSize: figureFontSize(n.value) }}>
            {n.value}
          </div>
          <div className="trace">{n.trace.text}</div>
        </>
      );
    case "visual":
      return <VisualNode n={n} />;
    case "thought":
      return n.fresh ? (
        <div className="bubble">{n.text.length > 170 ? `${n.text.slice(0, 169).trimEnd()}…` : n.text}</div>
      ) : (
        <>
          <div className="mark" />
          <div className="full">{n.text}</div>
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
}

export const NodeView = memo(function NodeView({ node: n, enterFrom, hl, selected }: Props) {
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

  const sized = n.type === "dot" || n.type === "query" || n.type === "visual";
  return (
    <div
      ref={ref}
      className={`node ${classFor(n)}${hl ? " hl" : ""}${selected ? " selected" : ""}`}
      data-id={n.id}
      title={n.type === "dot" ? n.title : undefined}
      style={{ transform: target, width: n.w ? n.w : undefined, height: sized ? n.h : undefined }}
    >
      <Body n={n} />
    </div>
  );
});
