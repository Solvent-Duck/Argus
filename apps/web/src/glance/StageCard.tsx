// One Glance step, drawn by kind. Context over process: counts, what is happening now, what came out.

import type { CallKind, Stage, StageItem } from "@argus/core";
import { visualSize } from "@argus/core";
import { useEffect, useRef, useState } from "react";
import { Glyph, type GlyphName } from "../canvas/glyphs.tsx";
import { ControlCard } from "../chat/ControlCard.tsx";
import { Markdown } from "../chat/markdown.tsx";
import { VisualNode } from "../visuals/VisualNode.tsx";
import { splitLead } from "./lead.ts";

const KICKER: Record<Stage["kind"], string> = {
  inputs: "Inputs",
  search: "Searching",
  read: "Reading",
  weigh: "Trade-offs and decisions",
  act: "Working",
  results: "Results",
  answer: "Answer",
  control: "Waiting for you",
};
const KIND_GLYPH: Record<Stage["kind"], GlyphName> = {
  inputs: "attach",
  search: "query",
  read: "source",
  weigh: "choice",
  act: "transform",
  results: "artifact",
  answer: "extract",
  control: "question",
};
const CALL_GLYPH: Partial<Record<CallKind, GlyphName>> = {
  compute: "transform",
  effect: "effect",
  integration: "integration",
  skill: "skill",
  agent: "agent",
  todo: "todo",
};

type Of<T extends StageItem["type"]> = Extract<StageItem, { type: T }>;
const only = <T extends StageItem["type"]>(items: StageItem[], type: T) =>
  items.filter((i): i is Of<T> => i.type === type);

export function StageCard({ stage, vt }: { stage: Stage; vt: number }) {
  const live = stage.status !== "done";
  const ms = (stage.doneT ?? vt) - stage.t;
  return (
    <article
      className={`stage ${stage.kind} ${stage.status}`}
      aria-labelledby={`stage-title-${stage.id}`}
      data-stage={stage.kind}
    >
      <header className="stage-head">
        <div className="stage-kicker">
          <Glyph name={KIND_GLYPH[stage.kind]} />
          <span>{KICKER[stage.kind]}</span>
          {ms > 0 && stage.kind !== "answer" && <span className="stage-time">{duration(ms)}</span>}
        </div>
        <h2 id={`stage-title-${stage.id}`} className="stage-title" aria-live={live ? "polite" : undefined}>
          {stage.title}
        </h2>
        {stage.sub && <div className="stage-sub">{stage.sub}</div>}
        {stage.status === "active" && <div className="stage-progress" aria-hidden="true" />}
      </header>
      <div className="stage-body">
        <StageBody stage={stage} />
      </div>
      {(stage.thought || stage.aside) && (
        <footer className="stage-foot">
          {stage.thought && <p className="stage-thought">{stage.thought}</p>}
          {stage.aside && <span className="stage-aside">{stage.aside}</span>}
        </footer>
      )}
    </article>
  );
}

export function StageBody({ stage }: { stage: Stage }) {
  const { items } = stage;
  switch (stage.kind) {
    case "inputs":
      return (
        <ul className="stage-chips">
          {only(items, "file").map((f) => (
            <li key={f.id} className="chip">
              <Glyph name="attach" />
              <span className="chip-text">{f.name}</span>
              <span className="chip-meta">{bytes(f.bytes)}</span>
            </li>
          ))}
        </ul>
      );
    case "search":
      return (
        <ul className="stage-list">
          {only(items, "query").map((q) => (
            <li key={q.id} className={`stage-row ${q.status}`}>
              <Glyph name="query" />
              <span className="row-text">{q.label}</span>
              <span className="row-meta">{q.status === "pending" ? "…" : q.results}</span>
            </li>
          ))}
        </ul>
      );
    case "read": {
      const sources = only(items, "source");
      const now = [...sources].reverse().find((s) => s.status === "pending");
      return (
        <>
          <ul className="stage-chips">
            {sources.map((s) => (
              <li key={s.id} className={`chip ${s.status}`} title={s.title}>
                <span className="chip-mark" aria-hidden="true">
                  {(s.domain[0] ?? "·").toUpperCase()}
                </span>
                <span className="chip-text">{s.domain}</span>
              </li>
            ))}
          </ul>
          {now && <p className="stage-now">{now.title}</p>}
          {stage.count > sources.length && <p className="stage-more">and {stage.count - sources.length} more</p>}
        </>
      );
    }
    case "weigh":
      return (
        <ul className="stage-claims">
          {only(items, "claim").map((c) => {
            const { support, mixed, dispute } = c.tally.counts;
            const total = support + mixed + dispute;
            return (
              <li key={c.id} className="claim">
                <p className="claim-text">{c.text}</p>
                {total > 0 ? (
                  <>
                    <div className="tally" role="img" aria-label={`${support} for, ${mixed} mixed, ${dispute} against`}>
                      <span className="yes" style={{ flexGrow: support }} />
                      <span className="mixed" style={{ flexGrow: mixed }} />
                      <span className="no" style={{ flexGrow: dispute }} />
                    </div>
                    <div className="tally-legend">
                      <span>{support} for</span>
                      {mixed > 0 && <span>{mixed} mixed</span>}
                      <span>{dispute} against</span>
                    </div>
                  </>
                ) : (
                  <div className="tally-legend">No sources weighed in yet</div>
                )}
              </li>
            );
          })}
        </ul>
      );
    case "act":
      return (
        <ul className="stage-list">
          {only(items, "calls").map((g) => (
            <li key={g.id} className={`stage-row ${g.pending ? "pending" : "done"}`}>
              <Glyph name={CALL_GLYPH[g.kind] ?? "transform"} />
              <span className="row-text">
                {g.label}
                {g.latest && g.latest !== g.label && <span className="row-detail">{g.latest}</span>}
              </span>
              {g.count > 1 && <span className="row-meta">×{g.count}</span>}
            </li>
          ))}
        </ul>
      );
    case "results":
      return <Results items={items} />;
    case "answer":
      return <AnswerBody items={items} />;
    case "control": {
      const c = only(items, "control")[0];
      return c ? <ControlCard control={c.control} /> : null;
    }
  }
}

function Results({ items }: { items: StageItem[] }) {
  const figures = only(items, "figure");
  return (
    <>
      <Visuals items={only(items, "visual")} />
      {figures.length > 0 && (
        <ul className="stage-figures">
          {figures.map((f) => (
            <li key={f.id} className={`figure-tile ${f.trace.level}`} title={f.trace.text}>
              <span className="fig-value">{f.value}</span>
              <span className="fig-label">{f.label}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * The answer, read top to bottom: the agent's answer blurb as the headline, then the turn's visuals and
 * figures, then the fuller explanation.
 */
function AnswerBody({ items }: { items: StageItem[] }) {
  const text = withoutCitations(only(items, "answer")[0]?.text ?? "");
  const graphic = items.some((i) => i.type === "visual" || i.type === "figure");
  if (!graphic) return <Markdown className="stage-answer" text={text} />;
  const { lead, rest } = splitLead(text);
  return (
    <>
      {lead && <Markdown className="stage-answer stage-lead" text={lead} />}
      <Results items={items} />
      {rest && <Markdown className="stage-answer stage-rest" text={rest} />}
    </>
  );
}

/**
 * The step's visuals. On wide screens they wrap side by side; on phones they become a row you swipe
 * through, one per screen width, with dots to show where you are.
 */
function Visuals({ items }: { items: Of<"visual">[] }) {
  const ref = useRef<HTMLElement>(null);
  const [at, setAt] = useState(0);
  const pitch = (el: HTMLElement) => el.clientWidth + (Number.parseFloat(getComputedStyle(el).columnGap) || 0);
  const onScroll = () => {
    const el = ref.current;
    if (el) setAt(Math.min(items.length - 1, Math.round(el.scrollLeft / pitch(el))));
  };
  const go = (i: number) => {
    const el = ref.current;
    if (!el) return;
    const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: i * pitch(el), behavior: smooth ? "smooth" : "auto" });
  };
  if (!items.length) return null;
  return (
    <div className="visuals">
      <section
        ref={ref}
        className="stage-visuals"
        data-own-swipe
        onScroll={onScroll}
        aria-label={`${items.length} ${items.length === 1 ? "visual" : "visuals"}`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs focus to scroll by keyboard
        tabIndex={0}
      >
        {items.map((v) => (
          <FitVisual key={v.id} item={v} />
        ))}
      </section>
      {items.length > 1 && (
        <div className="vis-dots">
          {items.map((v, i) => (
            <button
              key={v.id}
              type="button"
              className="vis-dot"
              aria-label={`Show visual ${i + 1} of ${items.length}: ${v.visual.title}`}
              aria-current={i === at ? "true" : undefined}
              onClick={() => go(i)}
            />
          ))}
          <span className="vis-count" aria-hidden="true">
            {at + 1} / {items.length}
          </span>
        </div>
      )}
    </div>
  );
}

/** Draws a visual at its natural size, scaled down when the card is narrower than it. */
export function FitVisual({ item }: { item: Of<"visual"> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const { w, h } = visualSize(item.visual);
  useEffect(() => {
    // the row of visuals sets the room available; the visual itself is sized from it
    const el = ref.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e?.contentRect.width ?? 0));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const scale = width ? Math.min(1, width / w) : 1;
  return (
    <div ref={ref} className="fitvis">
      <div style={{ width: w * scale, height: h * scale }}>
        <div style={{ transform: `scale(${scale})`, transformOrigin: "0 0", width: w, height: h }}>
          <VisualNode n={item} />
        </div>
      </div>
    </div>
  );
}

/** Glance gives the conclusion, not its trail: inline citations go (the chat and canvas keep them). */
export function withoutCitations(text: string): string {
  return text.replace(/\s*\((?:\[[^\]]*\]\([^)]*\)(?:,\s*|;\s*)?)+\)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
