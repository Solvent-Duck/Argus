// Layout + scene graph: RunState -> positioned, render-ready nodes and edges.
// Deterministic and append-only by column, so nothing jumps when new work arrives.
// Renderers (DOM today, possibly WebGL later) consume `Scene` and never touch RunState.

import type { Stance } from "./events.ts";
import {
  type FigureTrace,
  figureTrace,
  type Phase,
  type RunState,
  type StanceTally,
  type Status,
  stanceTally,
  type VisualTrace,
  visualTrace,
  type WorkKind,
} from "./state.ts";
import { domainOf } from "./text.ts";
import type { Visual } from "./visual.ts";
import { visualSize } from "./visual-layout.ts";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Column x positions and card widths. Exposed so renderers and tests agree. */
export const COL = { a: 0, b: 420, c: 750, d: 1080, e: 1370 } as const;
export const WIDTH = { pill: 214, src: 236, axis: 262, work: 236 } as const;
/** How long a thought stays as a bubble before collapsing to a mark. */
export const THOUGHT_BUBBLE_MS = 3600;

interface Base extends Rect {
  id: string;
  /** where the node animates in from: another node id, or the agent cursor */
  from?: string;
  /** source URLs this node relates to; drives cross-highlighting with the chat */
  urls: string[];
}
export type SceneNode = Base &
  (
    | { type: "goal"; prompt: string; phase: Phase; model: string; elapsedMs: number | null }
    | { type: "colhead"; label: string }
    | { type: "query"; label: string; status: Status; tool: string }
    | { type: "qcount"; results: number; read: number }
    | { type: "dot"; read: boolean; gone: boolean; title: string }
    | { type: "source"; domain: string; title: string; status: Status; origin: string; url: string }
    | { type: "extract"; text: string }
    | { type: "choice"; text: string; tally: StanceTally }
    | { type: "work"; kind: WorkKind; label: string; out: string; detail: string; status: Status }
    | { type: "figure"; label: string; value: string; trace: FigureTrace }
    | { type: "visual"; visual: Visual; trace: VisualTrace; rev: number }
    | { type: "thought"; text: string; fresh: boolean }
  );
export type SceneNodeType = SceneNode["type"];
/** A scene node before layout assigns its rectangle. Distributes over the union. */
type Unplaced<N = SceneNode> = N extends SceneNode ? Omit<N, keyof Rect> : never;

export type EdgeKind = "feed" | Exclude<Stance, "silent"> | "figure";
export interface SceneEdge {
  id: string;
  kind: EdgeKind;
  d: string;
  urls: string[];
}
export interface Scene {
  nodes: SceneNode[];
  edges: SceneEdge[];
  byId: Map<string, SceneNode>;
  cursor: { x: number; y: number; visible: boolean };
  /** content bounds, excluding column headers */
  bounds: { x0: number; y0: number; x1: number; y1: number };
}

export function layout(S: RunState): Map<string, Rect> {
  const P = new Map<string, Rect>();
  const put = (id: string, x: number, y: number, w: number, h: number) => P.set(id, { x, y, w, h });
  put("goal", 0, -170, S.visuals.length ? COL.e + Math.max(...S.visuals.map((x) => visualSize(x.visual).w)) : 1300, 56);

  // column A: searches. A finished search folds once a later claim has been declared.
  let y = 0;
  for (const q of S.queries) {
    const folded = isFolded(S, q.status, q.doneT);
    put(q.id, COL.a, y, WIDTH.pill, 30);
    const read = q.results.filter((r) => S.srcByUrl.get(r.url)?.read);
    q.results.forEach((r, i) => {
      if (folded) {
        const k = read.indexOf(r);
        put(r.id, COL.a + WIDTH.pill + 10 + Math.max(k, 0) * 12, y + 11, 9, 9);
      } else {
        put(r.id, COL.a + WIDTH.pill + 12 + (i % 5) * 17, y + 2 + Math.floor(i / 5) * 17, 9, 9);
      }
    });
    put(`${q.id}:count`, COL.a + 12, y + 37, 200, 12);
    y += folded ? 62 : 76;
  }

  // column B: sources read, in reading order
  y = 0;
  for (const s of S.sources) {
    const h = s.extract ? 92 : 54;
    put(s.id, COL.b, y, WIDTH.src, 54);
    if (s.extract) put(`${s.id}:x`, COL.b + 14, y + 58, WIDTH.src - 14, 34);
    y += h + 12;
  }

  // column C: claims
  y = 0;
  for (const a of S.axes) {
    put(a.id, COL.c, y, WIDTH.axis, 104);
    y += 124;
  }

  // column D: work, then key figures, each in arrival order
  y = 0;
  for (const w of S.work) {
    put(w.id, COL.d, y, WIDTH.work, 52);
    y += 66;
  }
  if (S.work.length && S.figures.length) y += 10;
  for (const f of S.figures) {
    put(f.id, COL.d, y, WIDTH.work, 76);
    y += 90;
  }

  // column E: visuals the agent presented, in arrival order
  y = 0;
  for (const sv of S.visuals) {
    const { w, h } = visualSize(sv.visual);
    put(sv.id, COL.e, y, w, h);
    y += h + 16;
  }

  for (const [id, x] of [
    ["h:a", COL.a],
    ["h:b", COL.b],
    ["h:c", COL.c],
    ["h:d", COL.d],
    ["h:e", COL.e],
  ] as const)
    put(id, x, -40, 200, 12);
  return P;
}

function isFolded(S: RunState, status: Status, doneT: number | null): boolean {
  return status !== "pending" && S.axes.some((a) => a.t > (doneT ?? Number.POSITIVE_INFINITY));
}

export function contentBounds(P: Map<string, Rect>, S: RunState): Scene["bounds"] {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const [id, p] of P) {
    if (id.startsWith("h:")) continue;
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x + p.w);
    y1 = Math.max(y1, p.y + p.h);
  }
  if (!S.queries.length) x1 = Math.min(x1, 900);
  return { x0, y0, x1: x1 + 20, y1: y1 + 30 };
}

export function edgePath(a: Rect | undefined, b: Rect | undefined, kind: "curve" | "loop" = "curve"): string | null {
  if (!a || !b) return null;
  if (kind === "loop") {
    const x = a.x + a.w;
    const y1 = a.y + a.h / 2;
    const y2 = b.y + b.h / 2;
    return `M${x},${y1} C${x + 34},${y1} ${x + 34},${y2} ${x},${y2}`;
  }
  const x1 = a.x + a.w;
  const y1 = a.y + a.h / 2;
  const x2 = b.x;
  const y2 = b.y + Math.min(b.h / 2, 26);
  const dx = Math.max(40, (x2 - x1) * 0.5);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
}

const HEADS = {
  "h:a": "Searches",
  "h:b": "Read",
  "h:c": "Claims weighed",
  "h:d": "Work and results",
  "h:e": "Findings",
} as const;

/** Builds the full scene for state `S` at virtual time `vt` (thought bubbles depend on time). */
export function buildScene(S: RunState, vt: number): Scene {
  const P = layout(S);
  const nodes: SceneNode[] = [];
  const add = (n: Unplaced) => {
    const r = P.get(n.id);
    if (r) nodes.push({ ...r, ...n } as SceneNode);
  };

  add({
    id: "goal",
    type: "goal",
    urls: [],
    prompt: S.prompt,
    phase: S.phase,
    model: S.model,
    elapsedMs: S.phase === "done" && S.endedAt != null ? S.endedAt - S.startedAt : null,
  });
  const has = {
    "h:a": S.queries.length,
    "h:b": S.sources.length,
    "h:c": S.axes.length,
    "h:d": S.work.length + S.figures.length,
    "h:e": S.visuals.length,
  };
  for (const id of Object.keys(HEADS) as (keyof typeof HEADS)[])
    if (has[id]) add({ id, type: "colhead", urls: [], label: HEADS[id] });

  for (const q of S.queries) {
    const folded = isFolded(S, q.status, q.doneT);
    add({ id: q.id, type: "query", urls: q.results.map((r) => r.url), label: q.label, status: q.status, tool: q.tool });
    const nRead = q.results.filter((r) => S.srcByUrl.get(r.url)?.read).length;
    if (q.status !== "pending")
      add({ id: `${q.id}:count`, type: "qcount", urls: [], results: q.results.length, read: nRead });
    for (const r of q.results) {
      const read = !!S.srcByUrl.get(r.url)?.read;
      add({
        id: r.id,
        type: "dot",
        from: q.id,
        urls: [r.url],
        read,
        gone: folded && !read,
        title: `${r.title} · ${domainOf(r.url)}`,
      });
    }
  }
  for (const s of S.sources) {
    add({
      id: s.id,
      type: "source",
      from: s.fromDot ?? "cursor",
      urls: [s.url],
      url: s.url,
      domain: s.domain,
      title: s.title,
      status: s.status,
      origin: originBadge(s.domain, s.origin),
    });
    if (s.extract) add({ id: `${s.id}:x`, type: "extract", from: s.id, urls: [s.url], text: s.extract });
  }
  for (const a of S.axes) {
    const tally = stanceTally(S, a.text);
    add({ id: a.id, type: "choice", from: "cursor", urls: tally.urls, text: a.text, tally });
  }
  for (const w of S.work) {
    add({
      id: w.id,
      type: "work",
      from: "cursor",
      urls: [],
      kind: w.kind,
      label: w.label,
      out: w.out,
      detail: w.detail,
      status: w.status,
    });
  }
  for (const f of S.figures) {
    const trace = figureTrace(S, f);
    add({
      id: f.id,
      type: "figure",
      from: trace.target ?? "cursor",
      urls: f.ref.startsWith("tool:") ? [] : [f.ref],
      label: f.label,
      value: f.value,
      trace,
    });
  }

  for (const sv of S.visuals) {
    const trace = visualTrace(S, sv);
    add({
      id: sv.id,
      type: "visual",
      from: trace.refs.find((r) => r.trace.target)?.trace.target ?? "cursor",
      urls: trace.refs.map((r) => r.ref).filter((r) => !r.startsWith("tool:")),
      visual: sv.visual,
      trace,
      rev: sv.rev,
    });
  }

  // thoughts: a bubble while fresh, then a small mark beside what the agent was doing
  const perAnchor = new Map<string, number>();
  S.thoughts.forEach((th, i) => {
    const anc = P.get(th.anchor) ?? P.get("goal");
    if (!anc) return;
    const k = perAnchor.get(th.anchor) ?? 0;
    perAnchor.set(th.anchor, k + 1);
    const fresh = vt - th.t < THOUGHT_BUBBLE_MS && i === S.thoughts.length - 1 && S.phase !== "done";
    const isGoal = !P.get(th.anchor) || th.anchor === "goal";
    const bx = isGoal ? 0 : anc.x + anc.w + 12;
    const by = isGoal ? -104 : anc.y - 4;
    const mx = isGoal ? -18 : anc.x - 16 - k * 11;
    const my = isGoal ? -150 : anc.y + 4;
    nodes.push({
      id: th.id,
      type: "thought",
      urls: [],
      text: th.text,
      fresh,
      x: fresh ? bx : mx,
      y: fresh ? by : my,
      w: 0,
      h: 0,
    });
  });

  const edges = buildEdges(S, P);
  const bounds = contentBounds(P, S);
  return { nodes, edges, byId: new Map(nodes.map((n) => [n.id, n])), cursor: cursorPos(S, P, bounds), bounds };
}

/** "via EIA" badge, shown only when the scored origin differs from the site the source was read on. */
function originBadge(domain: string, origin: string): string {
  if (!origin) return "";
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  return norm(domain).includes(norm(origin)) ? "" : origin;
}

function buildEdges(S: RunState, P: Map<string, Rect>): SceneEdge[] {
  const E: SceneEdge[] = [];
  const push = (id: string, kind: EdgeKind, d: string | null, urls: string[]) => {
    if (d) E.push({ id, kind, d, urls });
  };
  for (const s of S.sources) {
    if (s.fromDot) push(`e:feed:${s.id}`, "feed", edgePath(P.get(s.fromDot), P.get(s.id)), [s.url]);
    for (const a of S.axes) {
      const v = s.stance[a.text];
      if (v && v !== "silent") push(`e:st:${s.id}:${a.id}`, v, edgePath(P.get(s.id), P.get(a.id)), [s.url]);
    }
  }
  for (const f of S.figures) {
    if (f.ref.startsWith("tool:"))
      push(`e:fig:${f.id}`, "figure", edgePath(P.get(`w:${f.ref.slice(5)}`), P.get(f.id), "loop"), []);
    else if (S.srcByUrl.get(f.ref)?.read)
      push(`e:fig:${f.id}`, "figure", edgePath(P.get(`s:${f.ref}`), P.get(f.id)), [f.ref]);
  }
  for (const sv of S.visuals)
    for (const { ref, trace } of visualTrace(S, sv).refs) {
      if (!trace.target || (trace.level !== "read" && trace.level !== "computed")) continue;
      push(
        `e:vis:${sv.id}:${ref}`,
        "figure",
        edgePath(P.get(trace.target), P.get(sv.id)),
        ref.startsWith("tool:") ? [] : [ref],
      );
    }
  return E;
}

function cursorPos(S: RunState, P: Map<string, Rect>, bounds: Scene["bounds"]): Scene["cursor"] {
  let tgt: Rect;
  if (S.cursor === "chat") {
    const last = S.figures.at(-1);
    const anchor = (last && P.get(last.id)) ?? P.get("goal");
    tgt = { x: bounds.x1 + 20, y: anchor?.y ?? 0, w: 0, h: 0 };
  } else {
    tgt = P.get(S.cursor) ?? P.get("goal") ?? { x: 0, y: 0, w: 0, h: 0 };
  }
  return { x: tgt.x + Math.min(tgt.w, 200) * 0.6, y: tgt.y + Math.min(tgt.h, 40) * 0.7, visible: S.seq > 0 };
}
