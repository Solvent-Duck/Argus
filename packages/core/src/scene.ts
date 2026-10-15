// Layout + scene graph: RunState -> positioned, render-ready nodes and edges.
// Each user turn is a horizontal band, stacked top to bottom. Lanes line up across bands:
//   gather (searches, then sources read) · weigh (claims, research lens only) · act (tool calls) · results (figures)
// Within a band everything is append-only, so nothing jumps when new work arrives.
// SceneBuilder caches each band's nodes by the turn's revision counter, so unchanged bands keep their node
// objects (renderers can skip them) and only the active band is rebuilt.
// Renderers (DOM today, possibly WebGL later) consume `Scene` and never touch RunState.

import type { Bounds } from "./camera.ts";
import type { Stance } from "./events.ts";
import { SpatialIndex } from "./spatial.ts";
import {
  type FigureTrace,
  figureTrace,
  type Phase,
  type RunState,
  type StanceTally,
  type Status,
  stanceTally,
  type Work,
} from "./state.ts";
import { domainOf } from "./text.ts";
import type { CallExtra, CallKind } from "./tools.ts";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Lane x positions and card widths. Exposed so renderers and tests agree. */
export const COL = { search: 0, read: 420, weigh: 750 } as const;
export const WIDTH = { pill: 214, src: 236, axis: 262, call: 260, figure: 236 } as const;
export const BAND_GAP = 72;
export const TURN_HEAD = 44;
/** How long a thought stays as a bubble before collapsing to a mark. */
export const THOUGHT_BUBBLE_MS = 3600;

/** Where the act and results lanes sit. Without claims, the weigh lane collapses. */
export function lanes(hasWeigh: boolean) {
  const act = hasWeigh ? 1080 : COL.weigh;
  return { ...COL, act, results: act + WIDTH.call + 70 };
}

interface Base extends Rect {
  id: string;
  /** where the node animates in from: another node id, or the agent cursor */
  from?: string;
  /** source URLs this node relates to; drives cross-highlighting with the chat */
  urls: string[];
  /** tool calls behind this node, for the inspector */
  toolIds?: string[];
  turn?: number;
  /** "main", or the sub-agent call it ran inside */
  scope?: string;
}
export type SceneNode = Base &
  (
    | { type: "goal"; prompt: string; phase: Phase; model: string; elapsedMs: number | null; turns: number }
    | { type: "colhead"; label: string }
    | { type: "turn"; n: number; text: string; current: boolean }
    | { type: "query"; label: string; status: Status; tool: string }
    | { type: "qcount"; results: number; read: number; summary: string }
    | { type: "dot"; read: boolean; gone: boolean; title: string }
    | { type: "source"; domain: string; title: string; status: Status; origin: string; url: string }
    | { type: "extract"; text: string }
    | { type: "choice"; text: string; tally: StanceTally }
    | {
        type: "call";
        kind: CallKind;
        tool: string;
        label: string;
        out: string;
        detail: string;
        status: Status;
        server?: string;
        extra?: CallExtra;
        permission?: Work["permission"];
        elapsedS?: number;
      }
    | { type: "figure"; label: string; value: string; trace: FigureTrace }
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
  /** grid index over nodes, for culling and hit testing */
  index: SpatialIndex<SceneNode>;
  cursor: { x: number; y: number; visible: boolean };
  /** content bounds, excluding column headers */
  bounds: Bounds;
  /** turn bands, top to bottom */
  bands: { turn: number; y: number; h: number }[];
}

/** Card height by kind, so layout and DOM agree; the renderer sets it explicitly and clips overflow. */
export function callHeight(w: Pick<Work, "kind" | "extra">): number {
  const x = w.extra;
  if (x?.type === "todos") return 64 + 19 * Math.min(x.items.length, 8) + (x.items.length > 8 ? 19 : 0);
  if (x?.type === "questions") return Math.min(220, 44 + 50 * x.questions.length);
  if (x?.type === "plan") return 150;
  if (x?.type === "command") return 72;
  if (w.kind === "agent") return 66;
  if (w.kind === "meta") return 34;
  return 54;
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

function isFolded(S: RunState, turn: number, status: Status, doneT: number | null): boolean {
  return status !== "pending" && S.axes.some((a) => a.turn === turn && a.t > (doneT ?? Number.POSITIVE_INFINITY));
}

/** "via EIA" badge, shown only when the scored origin differs from the site the source was read on. */
function originBadge(domain: string, origin: string): string {
  if (!origin) return "";
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  return norm(domain).includes(norm(origin)) ? "" : origin;
}

interface BandItems {
  queries: RunState["queries"];
  sources: RunState["sources"];
  axes: RunState["axes"];
  work: RunState["work"];
  figures: RunState["figures"];
}

const HEADS = [
  ["h:search", "search", "Searches"],
  ["h:read", "read", "Read"],
  ["h:weigh", "weigh", "Claims weighed"],
  ["h:act", "act", "Work"],
  ["h:results", "results", "Results"],
] as const;

export class SceneBuilder {
  private cache = new Map<number, { key: string; nodes: SceneNode[]; h: number }>();

  reset(): void {
    this.cache.clear();
  }

  build(S: RunState, vt: number): Scene {
    const hasWeigh = S.axes.length > 0;
    const L = lanes(hasWeigh);
    const multi = S.turns > 1;

    // bucket items by turn
    const buckets = new Map<number, BandItems>();
    const bucket = (t: number) => {
      let b = buckets.get(t);
      if (!b) {
        b = { queries: [], sources: [], axes: [], work: [], figures: [] };
        buckets.set(t, b);
      }
      return b;
    };
    for (const q of S.queries) bucket(q.turn).queries.push(q);
    for (const s of S.sources) bucket(s.turn).sources.push(s);
    for (const a of S.axes) bucket(a.turn).axes.push(a);
    for (const w of S.work) bucket(w.turn).work.push(w);
    for (const f of S.figures) bucket(f.turn).figures.push(f);
    const turns = [
      ...new Set([...buckets.keys(), ...(multi ? Array.from({ length: S.turns }, (_, i) => i + 1) : [])]),
    ].sort((a, b) => a - b);

    const nodes: SceneNode[] = [];
    const bands: Scene["bands"] = [];
    let y = 0;
    for (const turn of turns) {
      const items = buckets.get(turn) ?? { queries: [], sources: [], axes: [], work: [], figures: [] };
      const key = `${S.bandRev[turn] ?? 0}|${y}|${hasWeigh}|${multi}|${multi && turn === S.turns}`;
      let band = this.cache.get(turn);
      if (!band || band.key !== key) {
        band = { key, ...this.buildBand(S, turn, items, y, L, multi) };
        this.cache.set(turn, band);
      }
      nodes.push(...band.nodes);
      bands.push({ turn, y, h: band.h });
      y += band.h + BAND_GAP;
    }
    for (const t of this.cache.keys()) if (!turns.includes(t)) this.cache.delete(t);

    // global nodes: the goal band and column heads
    const right = Math.max(1300, (S.figures.length ? L.results + WIDTH.figure : L.act + WIDTH.call) + 20);
    const first = S.chat.find((m) => m.kind === "user");
    nodes.unshift({
      id: "goal",
      type: "goal",
      urls: [],
      x: 0,
      y: -170,
      w: S.queries.length || S.work.length ? right : 1300,
      h: 56,
      prompt: multi && first?.kind === "user" ? first.text : S.prompt,
      phase: S.phase,
      model: S.model,
      elapsedMs: S.phase === "done" && S.endedAt != null ? S.endedAt - S.startedAt : null,
      turns: S.turns,
    });
    const has = {
      search: S.queries.length,
      read: S.sources.length,
      weigh: S.axes.length,
      act: S.work.length,
      results: S.figures.length,
    };
    for (const [id, lane, label] of HEADS)
      if (has[lane]) nodes.push({ id, type: "colhead", urls: [], label, x: L[lane], y: -40, w: 200, h: 12 });

    const byId = new Map(nodes.map((n) => [n.id, n]));
    this.addThoughts(S, vt, nodes, byId);
    const bounds = contentBounds(nodes, S);
    return {
      nodes,
      edges: buildEdges(S, byId),
      byId,
      index: new SpatialIndex(nodes.filter((n) => n.type !== "thought")),
      cursor: cursorPos(S, byId, bounds),
      bounds,
      bands,
    };
  }

  private buildBand(
    S: RunState,
    turn: number,
    items: BandItems,
    y0: number,
    L: ReturnType<typeof lanes>,
    multi: boolean,
  ): { nodes: SceneNode[]; h: number } {
    const nodes: SceneNode[] = [];
    const add = (n: Unplaced, r: Rect) => nodes.push({ ...r, turn, ...n } as SceneNode);
    let top = y0;
    if (multi) {
      const user = S.chat.filter((m) => m.kind === "user")[turn - 1];
      add(
        {
          id: `turn:${turn}`,
          type: "turn",
          urls: [],
          n: turn,
          text: user?.kind === "user" ? user.text : "",
          current: turn === S.turns,
        },
        { x: 0, y: y0, w: 900, h: 28 },
      );
      top = y0 + TURN_HEAD;
    }
    let bottom = top;

    // gather: searches, each with its result dots. A finished search folds once a later claim is declared.
    let y = top;
    for (const q of items.queries) {
      const folded = isFolded(S, turn, q.status, q.doneT);
      add(
        {
          id: q.id,
          type: "query",
          urls: q.results.map((r) => r.url),
          toolIds: [q.toolId],
          scope: q.scope,
          label: q.label,
          status: q.status,
          tool: q.tool,
        },
        { x: L.search, y, w: WIDTH.pill, h: 30 },
      );
      const read = q.results.filter((r) => S.srcByUrl.get(r.url)?.read);
      q.results.forEach((r, i) => {
        const isRead = !!S.srcByUrl.get(r.url)?.read;
        const k = read.indexOf(r);
        const rect = folded
          ? { x: L.search + WIDTH.pill + 10 + Math.max(k, 0) * 12, y: y + 11, w: 9, h: 9 }
          : { x: L.search + WIDTH.pill + 12 + (i % 5) * 17, y: y + 2 + Math.floor(i / 5) * 17, w: 9, h: 9 };
        add(
          {
            id: r.id,
            type: "dot",
            from: q.id,
            urls: [r.url],
            read: isRead,
            gone: folded && !isRead,
            title: `${r.title} · ${domainOf(r.url)}`,
          },
          rect,
        );
      });
      if (q.status !== "pending")
        add(
          {
            id: `${q.id}:count`,
            type: "qcount",
            urls: [],
            results: q.results.length,
            read: read.length,
            summary: q.summary,
          },
          { x: L.search + 12, y: y + 37, w: 200, h: 12 },
        );
      y += folded ? 62 : 76;
    }
    bottom = Math.max(bottom, y);

    // gather: sources read, in reading order
    y = top;
    for (const s of items.sources) {
      add(
        {
          id: s.id,
          type: "source",
          from: s.fromDot ?? "cursor",
          urls: [s.url],
          toolIds: s.toolIds,
          scope: s.scope,
          url: s.url,
          domain: s.domain,
          title: s.title,
          status: s.status,
          origin: originBadge(s.domain, s.origin),
        },
        { x: L.read, y, w: WIDTH.src, h: 54 },
      );
      if (s.extract)
        add(
          { id: `${s.id}:x`, type: "extract", from: s.id, urls: [s.url], text: s.extract },
          { x: L.read + 14, y: y + 58, w: WIDTH.src - 14, h: 34 },
        );
      y += (s.extract ? 92 : 54) + 12;
    }
    bottom = Math.max(bottom, y);

    // weigh: claims
    y = top;
    for (const a of items.axes) {
      const tally = stanceTally(S, a.text);
      add(
        { id: a.id, type: "choice", from: "cursor", urls: tally.urls, text: a.text, tally },
        { x: L.weigh, y, w: WIDTH.axis, h: 104 },
      );
      y += 124;
    }
    bottom = Math.max(bottom, y);

    // act: tool calls, in arrival order
    y = top;
    for (const w of items.work) {
      const h = callHeight(w);
      add(
        {
          id: w.id,
          type: "call",
          from: "cursor",
          urls: [],
          toolIds: [w.toolId],
          scope: w.scope,
          kind: w.kind,
          tool: w.tool,
          label: w.label,
          out: w.out,
          detail: w.detail,
          status: w.status,
          ...(w.server ? { server: w.server } : {}),
          ...(w.extra ? { extra: w.extra } : {}),
          ...(w.permission ? { permission: w.permission } : {}),
          ...(w.elapsedS !== undefined ? { elapsedS: w.elapsedS } : {}),
        },
        { x: L.act, y, w: WIDTH.call, h },
      );
      y += h + 14;
    }
    bottom = Math.max(bottom, y);

    // results: key figures
    y = top;
    for (const f of items.figures) {
      const trace = figureTrace(S, f);
      add(
        {
          id: f.id,
          type: "figure",
          from: trace.target ?? "cursor",
          urls: f.ref.startsWith("tool:") ? [] : [f.ref],
          label: f.label,
          value: f.value,
          trace,
        },
        { x: L.results, y, w: WIDTH.figure, h: 76 },
      );
      y += 90;
    }
    bottom = Math.max(bottom, y);

    return { nodes, h: Math.max(bottom - y0, multi ? TURN_HEAD : 0) };
  }

  /** Thoughts: a bubble while fresh, then a small mark beside what the agent was doing. */
  private addThoughts(S: RunState, vt: number, nodes: SceneNode[], byId: Map<string, SceneNode>): void {
    const perAnchor = new Map<string, number>();
    const goal = byId.get("goal");
    S.thoughts.forEach((th, i) => {
      const anc = byId.get(th.anchor) ?? goal;
      if (!anc) return;
      const k = perAnchor.get(th.anchor) ?? 0;
      perAnchor.set(th.anchor, k + 1);
      const fresh = vt - th.t < THOUGHT_BUBBLE_MS && i === S.thoughts.length - 1 && S.phase !== "done";
      const isGoal = !byId.get(th.anchor) || th.anchor === "goal";
      const bx = isGoal ? 0 : anc.x + anc.w + 12;
      const by = isGoal ? -104 : anc.y - 4;
      const mx = isGoal ? -18 : anc.x - 16 - k * 11;
      const my = isGoal ? -150 : anc.y + 4;
      const n: SceneNode = {
        id: th.id,
        type: "thought",
        urls: [],
        text: th.text,
        fresh,
        x: fresh ? bx : mx,
        y: fresh ? by : my,
        w: 0,
        h: 0,
      };
      nodes.push(n);
      byId.set(n.id, n);
    });
  }
}

/** Builds a scene from scratch. Long-lived renderers should keep a SceneBuilder to reuse unchanged bands. */
export function buildScene(S: RunState, vt: number): Scene {
  return new SceneBuilder().build(S, vt);
}

function contentBounds(nodes: SceneNode[], S: RunState): Bounds {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const p of nodes) {
    if (p.type === "colhead" || p.type === "thought") continue;
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x + p.w);
    y1 = Math.max(y1, p.y + p.h);
  }
  if (!S.queries.length && !S.work.length) x1 = Math.min(x1, 900);
  return { x0, y0, x1: x1 + 20, y1: y1 + 30 };
}

function buildEdges(S: RunState, byId: Map<string, SceneNode>): SceneEdge[] {
  const E: SceneEdge[] = [];
  const push = (id: string, kind: EdgeKind, d: string | null, urls: string[]) => {
    if (d) E.push({ id, kind, d, urls });
  };
  for (const s of S.sources) {
    if (s.fromDot) push(`e:feed:${s.id}`, "feed", edgePath(byId.get(s.fromDot), byId.get(s.id)), [s.url]);
    for (const a of S.axes) {
      const v = s.stance[a.text];
      if (v && v !== "silent") push(`e:st:${s.id}:${a.id}`, v, edgePath(byId.get(s.id), byId.get(a.id)), [s.url]);
    }
  }
  for (const f of S.figures) {
    if (f.ref.startsWith("tool:"))
      push(`e:fig:${f.id}`, "figure", edgePath(byId.get(`w:${f.ref.slice(5)}`), byId.get(f.id)), []);
    else if (S.srcByUrl.get(f.ref)?.read)
      push(`e:fig:${f.id}`, "figure", edgePath(byId.get(`s:${f.ref}`), byId.get(f.id)), [f.ref]);
  }
  return E;
}

function cursorPos(S: RunState, byId: Map<string, SceneNode>, bounds: Bounds): Scene["cursor"] {
  let tgt: Rect;
  if (S.cursor === "chat") {
    const last = S.figures.at(-1) ?? S.work.at(-1);
    const anchor = (last && byId.get(last.id)) ?? byId.get("goal");
    tgt = { x: bounds.x1 + 20, y: anchor?.y ?? 0, w: 0, h: 0 };
  } else {
    tgt = byId.get(S.cursor) ?? byId.get("goal") ?? { x: 0, y: 0, w: 0, h: 0 };
  }
  return { x: tgt.x + Math.min(tgt.w, 200) * 0.6, y: tgt.y + Math.min(tgt.h, 40) * 0.7, visible: S.seq > 0 };
}
