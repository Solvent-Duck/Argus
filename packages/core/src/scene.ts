// Layout + scene graph: RunState -> positioned, render-ready nodes and edges.
// Each user turn is a horizontal band, stacked top to bottom. Lanes line up across bands:
//   gather (searches, then sources read) · weigh (claims, research lens only) · act (tool calls) · results (figures)
// Within a band everything is append-only, so nothing jumps when new work arrives.
// A sub-agent's call card is a frame: everything the sub-agent does is laid out inside it, nested to any depth,
// and a frame can collapse to its card. Frames make the act lane as wide as its widest frame.
// SceneBuilder caches each band's nodes by the turn's revision counter, so unchanged bands keep their node
// objects (renderers can skip them) and only the active band is rebuilt.
// Renderers (DOM today, possibly WebGL later) consume `Scene` and never touch RunState.

import type { Bounds } from "./camera.ts";
import { type CursorStatus, cursorStatus, cursorVerb } from "./cursor.ts";
import { type BottomLine, type Deliverable, type Progress, progressOf, type Step } from "./deliverable.ts";
import type { AttachmentKind, Stance } from "./events.ts";
import { findPreset } from "./presets.ts";
import { SpatialIndex } from "./spatial.ts";
import {
  type FigureTrace,
  figureTrace,
  type Phase,
  type RunState,
  type StanceTally,
  type Status,
  stanceTally,
  type TaskStatus,
  type VisualTrace,
  visualTrace,
  type Work,
} from "./state.ts";
import { domainOf } from "./text.ts";
import type { CallExtra, CallKind } from "./tools.ts";
import type { Visual } from "./visual.ts";
import { visualSize, wrapText } from "./visual-layout.ts";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Card widths. Exposed so renderers and tests agree. */
export const WIDTH = { pill: 214, src: 236, axis: 262, call: 260, figure: 236, deliverable: 300 } as const;
export const BAND_GAP = 72;
export const TURN_HEAD = 44;
/** How long a thought stays as a bubble before collapsing to a mark. */
export const THOUGHT_BUBBLE_MS = 3600;

export type LaneName = "inputs" | "search" | "read" | "weigh" | "act" | "results";
export const LANE_ORDER: readonly LaneName[] = ["inputs", "search", "read", "weigh", "act", "results"];
/**
 * Lanes wrap into up to `maxCols` columns of even height, in reading order (down, then across), so a busy
 * turn grows wider before it grows taller. Results stay one linear column.
 * `width` is the footprint of one column; `pitch` is the distance between its columns.
 */
export const LANE: Record<LaneName, { width: number; pitch: number; maxCols: number }> = {
  inputs: { width: 200, pitch: 220, maxCols: 1 },
  search: { width: 320, pitch: 336, maxCols: 3 },
  read: { width: WIDTH.src, pitch: 262, maxCols: 3 },
  weigh: { width: WIDTH.axis, pitch: 292, maxCols: 3 },
  act: { width: WIDTH.call, pitch: 284, maxCols: 3 },
  results: { width: WIDTH.figure, pitch: 0, maxCols: 1 },
};
/** A lane splits into another column for every this much stacked height, up to its maxCols. */
export const COLUMN_TARGET = 560;
export const LANE_GAP = 90;

/** Frame geometry: the sub-agent's card on top, its work below, inset by `pad`. */
export const FRAME = { head: 66, pad: 12, gap: 10, bottom: 12 } as const;
/** Width of a search pill with its five columns of result dots. */
const QUERY_W = WIDTH.pill + 12 + 4 * 17 + 9;

/** What a sub-agent frame shows beyond its call card. */
export interface FrameInfo {
  collapsed: boolean;
  /** 1 for a sub-agent of the main agent */
  depth: number;
  status: TaskStatus;
  background: boolean;
  /** direct children: searches, sources and calls inside it */
  children: number;
  usage?: { tokens: number; toolUses: number; durationMs: number };
  lastTool?: string;
  summary?: string;
  taskId?: string;
}

export interface SceneOptions {
  /** frames the user expanded (true) or collapsed (false), by node id; others follow the default */
  frames?: ReadonlyMap<string, boolean>;
  /** who the cursor belongs to: the agent id (defaults to `agent`) */
  actor?: string;
}

/** An actor's cursor: where it is, what it is doing there, and whether it is working. */
export interface SceneCursor {
  actor: string;
  /** the node it sits on ("goal", "chat", or a node id) */
  node: string;
  x: number;
  y: number;
  visible: boolean;
  verb: string;
  status: CursorStatus;
  /** when the actor last did anything */
  since: number;
}

/** Frames start expanded for direct sub-agents and while running; finished nested ones start collapsed. */
export const frameExpandedByDefault = (depth: number, status: TaskStatus): boolean =>
  depth <= 1 || status === "running";

/** Splits stacked heights into at most `k` contiguous columns, minimising the tallest. Returns column starts. */
export function balanceColumns(heights: readonly number[], k: number): number[] {
  if (k <= 1 || heights.length <= 1) return [0];
  const fits = (limit: number) => {
    let cols = 1;
    let acc = 0;
    for (const h of heights) {
      if (acc + h > limit && acc > 0) {
        cols++;
        acc = 0;
      }
      acc += h;
    }
    return cols <= k;
  };
  let lo = Math.max(...heights);
  let hi = heights.reduce((a, b) => a + b, 0);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid)) hi = mid;
    else lo = mid + 1;
  }
  const starts = [0];
  let acc = 0;
  heights.forEach((h, i) => {
    if (acc + h > lo && acc > 0) {
      starts.push(i);
      acc = 0;
    }
    acc += h;
  });
  return starts;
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
  /** tokens this step consumed: what a result added to the context, or a thought's output */
  tokens?: number;
  /** on the team canvas: the agent whose work this is, and the node's id in that agent's own scene */
  agent?: string;
  ref?: string;
}
export type SceneNode = Base &
  (
    | {
        type: "goal";
        prompt: string;
        phase: Phase;
        model: string;
        elapsedMs: number | null;
        turns: number;
        /** output tokens over the run, the latest context size, and the cost so far */
        usage: { output: number; context: number; costUsd: number };
      }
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
        /** icon name from a toolkit entry */
        icon?: string;
        permission?: Work["permission"];
        /** control id the agent is waiting on for this call */
        waiting?: string;
        elapsedS?: number;
        /** set on a sub-agent's card: it is a frame, and its rect covers everything inside */
        frame?: FrameInfo;
        /** hooks that ran around the call */
        hooks?: Work["hooks"];
      }
    | { type: "marker"; kind: "compact"; text: string }
    | { type: "figure"; label: string; value: string; trace: FigureTrace }
    | {
        type: "attachment";
        attachmentId: string;
        name: string;
        kind: AttachmentKind;
        bytes: number;
        /** path in the session's work folder, e.g. attachments/data.csv */
        path: string;
        /** base64 bytes, when the recording embeds them */
        data?: string;
        mime: string;
      }
    | { type: "visual"; visual: Visual; trace: VisualTrace; rev: number }
    | {
        /** the work product the agent declared: its bottom line and a checklist of its steps */
        type: "deliverable";
        title: string;
        goal: string;
        /** the preset's name, e.g. "Diligence" */
        kind?: string;
        /** built by the bridge's distiller from the answer, not declared by the agent */
        distilled?: boolean;
        bottom: BottomLine | null;
        steps: Step[];
        progress: Progress;
        rev: number;
      }
    | { type: "thought"; text: string; fresh: boolean }
    | {
        /** an agent's area on the team canvas: its header and a backdrop behind its work */
        type: "territory";
        agent: string;
        name: string;
        role: string;
        color: string;
        status: CursorStatus;
        verb: string;
      }
    | {
        /** a source more than one agent read, in the team canvas's commons strip */
        type: "commons";
        url: string;
        domain: string;
        title: string;
        owners: string[];
      }
  );
export type SceneNodeType = SceneNode["type"];
/** A scene node before layout assigns its rectangle. Distributes over the union. */
type Unplaced<N = SceneNode> = N extends SceneNode ? Omit<N, keyof Rect> : never;

export type EdgeKind = "feed" | Exclude<Stance, "silent"> | "figure" | "shared" | "consult";
export interface SceneEdge {
  id: string;
  kind: EdgeKind;
  d: string;
  urls: string[];
  /** on the team canvas, the agent whose work it connects */
  agent?: string;
}
export interface Scene {
  nodes: SceneNode[];
  edges: SceneEdge[];
  byId: Map<string, SceneNode>;
  /** grid index over nodes, for culling and hit testing */
  index: SpatialIndex<SceneNode>;
  cursor: { x: number; y: number; visible: boolean };
  /** every actor's cursor; one per scene for now (the agent's), several on the team canvas */
  cursors: SceneCursor[];
  /** content bounds, excluding column headers */
  bounds: Bounds;
  /** turn bands, top to bottom */
  bands: { turn: number; y: number; h: number }[];
  /** x origin, column count and width of each lane, widest band wins */
  lanes: Record<LaneName, { x: number; cols: number; w: number }>;
  /** the area of active work: the cursor's lane, near the cursor, within its turn. The whole run when idle. */
  focus: Bounds;
}

/** Figure values are 24px mono: about 14 characters fit a line of the card. Long values wrap, up to 3 lines. */
const FIGURE_CHARS_PER_LINE = 14;
const FIGURE_LINE = 27;
export const FIGURE_MAX_LINES = 3;

/** How many lines a figure's value wraps to, breaking at spaces the way the browser does. */
export function figureLines(value: string): number {
  let lines = 1;
  let len = 0;
  for (const word of value.trim().split(/\s+/)) {
    // a word longer than a line still takes whole lines of its own
    const w = word.length;
    if (len === 0) len = w;
    else if (len + 1 + w <= FIGURE_CHARS_PER_LINE) len += 1 + w;
    else {
      lines++;
      len = w;
    }
    while (len > FIGURE_CHARS_PER_LINE) {
      lines++;
      len -= FIGURE_CHARS_PER_LINE;
    }
  }
  return Math.min(lines, FIGURE_MAX_LINES);
}

export const figureHeight = (value: string): number => 76 + (figureLines(value) - 1) * FIGURE_LINE;

/** Rows of a deliverable card: its header (kicker, title, progress bar), the goal, the bottom line, the steps. */
export const DELIVERABLE_ROWS = {
  /** kicker, gaps and progress bar; each title line adds `titleLine` */
  head: 44,
  titleLine: 18,
  goalLine: 16,
  bottomLine: 18,
  /** padding above and below the bottom line */
  bottomPad: 14,
  stepLabel: 17,
  stepNote: 15,
  /** a step's top and bottom padding; a one-line step is 22 tall */
  stepPad: 5,
  pad: 10,
} as const;
/** text width of the card: 300 wide less its padding (28), at a conservative width per character */
const DL_TEXT_W = WIDTH.deliverable - 28;
const DL_CHARS = {
  title: Math.floor(DL_TEXT_W / 7.8),
  goal: Math.floor(DL_TEXT_W / 6.2),
  bottom: Math.floor(DL_TEXT_W / 7.4),
  // steps start after the glyph column (20)
  step: Math.floor((DL_TEXT_W - 20) / 6.8),
  note: Math.floor((DL_TEXT_W - 20) / 6.2),
} as const;

export interface DeliverableLayout {
  h: number;
  headH: number;
  title: string[];
  goal: string[];
  goalH: number;
  bottom: string[];
  bottomH: number;
  steps: { label: string[]; note: string[]; h: number }[];
}

/**
 * The card's text wrapped to its width and each row's height: the title to three lines, the goal to three, the
 * bottom line to five, and each step's label and note to two each (the note on its own line under the label).
 */
export function deliverableLayout(
  d: Pick<Deliverable, "title" | "goal" | "steps"> & { bottom?: Pick<BottomLine, "line" | "verdict"> | null },
): DeliverableLayout {
  const R = DELIVERABLE_ROWS;
  const title = wrapText(d.title, DL_CHARS.title, 3);
  const goal = d.goal ? wrapText(d.goal, DL_CHARS.goal, 3) : [];
  // the verdict pill takes about eight characters of the bottom line's room
  const bottom = d.bottom ? wrapText(d.bottom.line, DL_CHARS.bottom - (d.bottom.verdict ? 8 : 0), 5) : [];
  const steps = d.steps.map((s) => {
    const label = wrapText(s.label, DL_CHARS.step, 2);
    const note = s.note ? wrapText(s.note, DL_CHARS.note, 2) : [];
    return { label, note, h: R.stepPad * 2 + label.length * R.stepLabel + note.length * R.stepNote };
  });
  const headH = R.head + title.length * R.titleLine;
  const goalH = goal.length * R.goalLine + (goal.length ? 2 : 0);
  const bottomH = bottom.length ? R.bottomPad + bottom.length * R.bottomLine : 0;
  const h = headH + goalH + bottomH + steps.reduce((a, s) => a + s.h, 0) + R.pad;
  return { h, headH, title, goal, goalH, bottom, bottomH, steps };
}

export const deliverableHeight = (
  d: Pick<Deliverable, "title" | "goal" | "steps"> & { bottom?: Pick<BottomLine, "line" | "verdict"> | null },
): number => deliverableLayout(d).h;

/** Card height by kind, so layout and DOM agree; the renderer sets it explicitly and clips overflow. */
export function callHeight(w: Pick<Work, "kind" | "extra">): number {
  const x = w.extra;
  if (x?.type === "todos") return 64 + 19 * Math.min(x.items.length, 8) + (x.items.length > 8 ? 19 : 0);
  if (x?.type === "questions") return Math.min(220, 44 + 50 * x.questions.length);
  if (x?.type === "plan") return 150;
  if (x?.type === "command") return 72;
  if (w.kind === "agent") return 66;
  if (x?.type === "consult") return x.reply ? 104 : 78;
  if (w.kind === "meta") return 34;
  return 54;
}

export function edgePath(
  a: Rect | undefined,
  b: Rect | undefined,
  kind: "curve" | "loop" | "down" = "curve",
): string | null {
  if (!a || !b) return null;
  if (kind === "down") {
    // bottom centre of a to top centre of b
    const x1 = a.x + a.w / 2;
    const y1 = a.y + a.h;
    const x2 = b.x + Math.min(b.w / 2, 100);
    const y2 = b.y;
    const dy = Math.max(40, (y2 - y1) * 0.5);
    return `M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 - dy} ${x2},${y2}`;
  }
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
  visuals: RunState["visuals"];
  deliverables: RunState["deliverables"];
  attachments: RunState["attachments"];
  markers: RunState["markers"];
}

const HEADS = [
  ["h:inputs", "inputs", "Inputs"],
  ["h:search", "search", "Searches"],
  ["h:read", "read", "Read"],
  ["h:weigh", "weigh", "Claims weighed"],
  ["h:act", "act", "Work"],
  ["h:results", "results", "Results"],
] as const;

/** A band laid out with lane-relative x, before lanes get their origins. */
interface BandPlan {
  placed: { lane: LaneName | null; node: SceneNode }[];
  cols: Record<LaneName, number>;
  /** how wide each lane's columns span in this band */
  extent: Record<LaneName, number>;
  h: number;
}

/** One stacked item in a lane: a card plus anything drawn with it (dots, an extract, a frame's contents). */
interface Unit {
  h: number;
  w: number;
  emit: (x: number, y: number) => void;
}
const UNIT_GAP: Record<LaneName, number> = { inputs: 12, search: 0, read: 12, weigh: 20, act: 14, results: 14 };

export class SceneBuilder {
  private cache = new Map<number, { key: string; plan: BandPlan; originsKey: string; nodes: SceneNode[] }>();

  reset(): void {
    this.cache.clear();
  }

  build(S: RunState, vt: number, opts: SceneOptions = {}): Scene {
    const multi = S.turns > 1;
    const framesKey = opts.frames ? [...opts.frames].map(([k, v]) => `${k}:${+v}`).join(",") : "";

    // bucket items by turn
    const buckets = new Map<number, BandItems>();
    const bucket = (t: number) => {
      let b = buckets.get(t);
      if (!b) {
        b = {
          queries: [],
          sources: [],
          axes: [],
          work: [],
          figures: [],
          visuals: [],
          deliverables: [],
          attachments: [],
          markers: [],
        };
        buckets.set(t, b);
      }
      return b;
    };
    for (const q of S.queries) bucket(q.turn).queries.push(q);
    for (const s of S.sources) bucket(s.turn).sources.push(s);
    for (const a of S.axes) bucket(a.turn).axes.push(a);
    for (const w of S.work) bucket(w.turn).work.push(w);
    for (const f of S.figures) bucket(f.turn).figures.push(f);
    for (const v of S.visuals) bucket(v.turn).visuals.push(v);
    for (const d of S.deliverables) bucket(d.turn).deliverables.push(d);
    for (const a of S.attachments) bucket(a.turn).attachments.push(a);
    for (const m of S.markers) bucket(m.turn).markers.push(m);
    const turns = [
      ...new Set([...buckets.keys(), ...(multi ? Array.from({ length: S.turns }, (_, i) => i + 1) : [])]),
    ].sort((a, b) => a - b);

    // plan each band (cached by its revision and position), then place lanes using the widest band
    const plans: {
      turn: number;
      y: number;
      entry: { key: string; plan: BandPlan; originsKey: string; nodes: SceneNode[] };
    }[] = [];
    let y = 0;
    for (const turn of turns) {
      const items = buckets.get(turn) ?? {
        queries: [],
        sources: [],
        axes: [],
        work: [],
        figures: [],
        visuals: [],
        deliverables: [],
        attachments: [],
        markers: [],
      };
      const key = `${S.bandRev[turn] ?? 0}|${y}|${multi}|${multi && turn === S.turns}|${framesKey}`;
      let entry = this.cache.get(turn);
      if (!entry || entry.key !== key) {
        entry = { key, plan: this.planBand(S, turn, items, y, multi, opts), originsKey: "", nodes: [] };
        this.cache.set(turn, entry);
      }
      plans.push({ turn, y, entry });
      y += entry.plan.h + BAND_GAP;
    }
    for (const t of this.cache.keys()) if (!turns.includes(t)) this.cache.delete(t);

    const lanes = {} as Scene["lanes"];
    let x = 0;
    for (const lane of LANE_ORDER) {
      const cols = Math.max(0, ...plans.map((p) => p.entry.plan.cols[lane]));
      const w = Math.max(0, ...plans.map((p) => p.entry.plan.extent[lane]));
      lanes[lane] = { x, cols, w };
      if (cols) x += w + LANE_GAP;
    }
    const originsKey = LANE_ORDER.map((l) => lanes[l].x).join(",");

    const nodes: SceneNode[] = [];
    const bands: Scene["bands"] = [];
    for (const { turn, y: by, entry } of plans) {
      if (entry.originsKey !== originsKey) {
        entry.nodes = entry.plan.placed.map(({ lane, node }) => (lane ? { ...node, x: node.x + lanes[lane].x } : node));
        entry.originsKey = originsKey;
      }
      nodes.push(...entry.nodes);
      bands.push({ turn, y: by, h: entry.plan.h });
    }

    // global nodes: the goal band and column heads
    const right = Math.max(1300, x - LANE_GAP + 20);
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
      usage: { output: S.tokens.output, context: S.tokens.context, costUsd: S.costUsd },
    });
    for (const [id, lane, label] of HEADS)
      if (lanes[lane].cols)
        nodes.push({ id, type: "colhead", urls: [], label, x: lanes[lane].x, y: -40, w: 200, h: 12 });

    const byId = new Map(nodes.map((n) => [n.id, n]));
    this.addThoughts(S, vt, nodes, byId);
    const bounds = contentBounds(nodes, S);
    const cursor = cursorPos(S, byId, bounds);
    const status = cursorStatus(S, vt);
    const cursors: SceneCursor[] = [
      { actor: opts.actor ?? "agent", node: S.cursor, ...cursor, verb: cursorVerb(S, status), status, since: S.lastT },
    ];
    return {
      nodes,
      edges: buildEdges(S, byId),
      byId,
      index: new SpatialIndex(nodes.filter((n) => n.type !== "thought")),
      cursor,
      cursors,
      bounds,
      bands,
      lanes,
      focus: focusBounds(S, cursor, bounds, bands, lanes),
    };
  }

  private planBand(
    S: RunState,
    turn: number,
    items: BandItems,
    y0: number,
    multi: boolean,
    opts: SceneOptions,
  ): BandPlan {
    const placed: BandPlan["placed"] = [];
    const cols: BandPlan["cols"] = { inputs: 0, search: 0, read: 0, weigh: 0, act: 0, results: 0 };
    const extent: BandPlan["extent"] = { inputs: 0, search: 0, read: 0, weigh: 0, act: 0, results: 0 };
    let lane: LaneName | null = null;
    const add = (n: Unplaced, r: Rect) => placed.push({ lane, node: { ...r, turn, ...n } as SceneNode });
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

    /**
     * Lays a lane's units into balanced columns and records how many it used and how wide they span. A lane with
     * wider units than usual (frames, visuals) spaces its columns to fit them.
     */
    const flow = (name: LaneName, units: Unit[]) => {
      if (!units.length) return;
      lane = name;
      const gap = UNIT_GAP[name];
      const width = Math.max(LANE[name].width, ...units.map((u) => u.w));
      const pitch = Math.max(LANE[name].pitch, width + (LANE[name].pitch - LANE[name].width));
      const heights = units.map((u) => u.h + gap);
      const total = heights.reduce((a, b) => a + b, 0);
      const k = Math.min(LANE[name].maxCols, Math.max(1, Math.ceil(total / COLUMN_TARGET)), units.length);
      const starts = balanceColumns(heights, k);
      let col = -1;
      let y = top;
      units.forEach((u, i) => {
        if (starts.includes(i)) {
          col++;
          y = top;
        }
        u.emit(col * pitch, y);
        y += u.h + gap;
        bottom = Math.max(bottom, y - gap);
      });
      cols[name] = col + 1;
      extent[name] = col * pitch + width;
    };

    // Sub-agent work goes inside its frame: everything whose scope is an agent call in this band.
    const frameIds = new Set(items.work.filter((w) => w.kind === "agent").map((w) => w.toolId));
    const framed = (scope: string) => scope !== "main" && frameIds.has(scope);
    const kids = new Map<string, { t: number; unit: () => Unit }[]>();
    const adopt = (scope: string, t: number, unit: () => Unit) => {
      const list = kids.get(scope) ?? [];
      list.push({ t, unit });
      kids.set(scope, list);
    };

    const queryUnit = (q: RunState["queries"][number]): Unit => {
      const folded = isFolded(S, turn, q.status, q.doneT);
      return {
        h: folded ? 62 : 76,
        w: QUERY_W,
        emit: (x, y) => {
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
            { x, y, w: WIDTH.pill, h: 30 },
          );
          const read = q.results.filter((r) => S.srcByUrl.get(r.url)?.read);
          q.results.forEach((r, i) => {
            const isRead = !!S.srcByUrl.get(r.url)?.read;
            const k = read.indexOf(r);
            const rect = folded
              ? { x: x + WIDTH.pill + 10 + Math.max(k, 0) * 12, y: y + 11, w: 9, h: 9 }
              : { x: x + WIDTH.pill + 12 + (i % 5) * 17, y: y + 2 + Math.floor(i / 5) * 17, w: 9, h: 9 };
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
                ...(q.tokens ? { tokens: q.tokens } : {}),
                summary: q.summary,
              },
              { x: x + 12, y: y + 37, w: 200, h: 12 },
            );
        },
      };
    };

    const sourceUnit = (s: RunState["sources"][number]): Unit => ({
      h: s.extract ? 92 : 54,
      w: WIDTH.src,
      emit: (x, y) => {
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
            ...(s.tokens ? { tokens: s.tokens } : {}),
          },
          { x, y, w: WIDTH.src, h: 54 },
        );
        if (s.extract)
          add(
            { id: `${s.id}:x`, type: "extract", from: s.id, urls: [s.url], text: s.extract },
            { x: x + 14, y: y + 58, w: WIDTH.src - 14, h: 34 },
          );
      },
    });

    const callNode = (w: Work, frame?: FrameInfo): Unplaced => ({
      id: w.id,
      type: "call",
      from: "cursor",
      urls: w.urls ?? [],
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
      ...(w.icon ? { icon: w.icon } : {}),
      ...(w.permission ? { permission: w.permission } : {}),
      ...(w.waiting ? { waiting: w.waiting } : {}),
      ...(w.elapsedS !== undefined ? { elapsedS: w.elapsedS } : {}),
      ...(w.tokens ? { tokens: w.tokens } : {}),
      ...(w.hooks?.length ? { hooks: w.hooks } : {}),
      ...(frame ? { frame } : {}),
    });

    const callUnit = (w: Work): Unit => {
      if (w.kind === "agent") return frameUnit(w);
      const h = callHeight(w);
      return { h, w: WIDTH.call, emit: (x, y) => add(callNode(w), { x, y, w: WIDTH.call, h }) };
    };

    /** A sub-agent's frame: its card, then its work stacked inside in arrival order, nested frames included. */
    const frameUnit = (w: Work): Unit => {
      const task = S.tasks.get(w.toolId);
      const children = (kids.get(w.toolId) ?? []).sort((a, b) => a.t - b.t);
      const depth = task?.depth ?? 1;
      const status: TaskStatus =
        task?.status ?? (w.status === "pending" ? "running" : w.status === "failed" ? "failed" : "completed");
      const expanded = children.length > 0 && (opts.frames?.get(w.id) ?? frameExpandedByDefault(depth, status));
      const units = expanded ? children.map((c) => c.unit()) : [];
      const innerW = Math.max(0, ...units.map((u) => u.w));
      const width = Math.max(WIDTH.call, innerW + 2 * FRAME.pad);
      const h = units.length
        ? FRAME.head + units.reduce((a, u) => a + u.h + FRAME.gap, 0) - FRAME.gap + FRAME.bottom
        : FRAME.head;
      const frame: FrameInfo = {
        collapsed: !expanded,
        depth,
        status,
        background: !!task?.background,
        children: children.length,
        ...(task?.usage ? { usage: task.usage } : {}),
        ...(task?.lastTool ? { lastTool: task.lastTool } : {}),
        ...(task?.summary ? { summary: task.summary } : {}),
        ...(task?.taskId ? { taskId: task.taskId } : {}),
      };
      return {
        h,
        w: width,
        emit: (x, y) => {
          add(callNode(w, frame), { x, y, w: width, h });
          let cy = y + FRAME.head;
          for (const u of units) {
            u.emit(x + FRAME.pad, cy);
            cy += u.h + FRAME.gap;
          }
        },
      };
    };

    // children of frames, keyed by the frame they sit in
    for (const q of items.queries) if (framed(q.scope)) adopt(q.scope, q.t, () => queryUnit(q));
    for (const s of items.sources) if (framed(s.scope)) adopt(s.scope, s.t ?? 0, () => sourceUnit(s));
    for (const w of items.work) if (framed(w.scope)) adopt(w.scope, w.t, () => callUnit(w));

    // inputs: files the user attached to this turn
    flow(
      "inputs",
      items.attachments.map((a) => {
        const h = a.kind === "image" ? 118 : 46;
        return {
          h,
          w: LANE.inputs.width,
          emit: (x: number, y: number) =>
            add(
              {
                id: `att:${a.id}`,
                type: "attachment",
                urls: [],
                attachmentId: a.id,
                name: a.name,
                kind: a.kind ?? "file",
                bytes: a.bytes,
                path: a.path ?? "",
                mime: a.mime,
                ...(a.data ? { data: a.data } : {}),
              },
              { x, y, w: LANE.inputs.width, h },
            ),
        };
      }),
    );

    // gather: searches, each with its result dots. A finished search folds once a later claim is declared.
    flow("search", items.queries.filter((q) => !framed(q.scope)).map(queryUnit));

    // gather: sources read, in reading order
    flow("read", items.sources.filter((s) => !framed(s.scope)).map(sourceUnit));

    // weigh: claims
    flow(
      "weigh",
      items.axes.map((a) => ({
        h: 104,
        w: WIDTH.axis,
        emit: (x, y) => {
          const tally = stanceTally(S, a.text);
          add(
            { id: a.id, type: "choice", from: "cursor", urls: tally.urls, text: a.text, tally },
            { x, y, w: WIDTH.axis, h: 104 },
          );
        },
      })),
    );

    // act: tool calls in arrival order; a sub-agent's call is a frame holding its work
    // compaction dividers sit between the calls, where the context was compacted
    flow(
      "act",
      [
        ...items.work.filter((w) => !framed(w.scope)).map((w) => ({ t: w.t, unit: () => callUnit(w) })),
        ...items.markers.map((m) => ({
          t: m.t,
          unit: (): Unit => ({
            h: 22,
            w: WIDTH.call,
            emit: (x, y) =>
              add({ id: m.id, type: "marker", urls: [], kind: m.kind, text: m.text }, { x, y, w: WIDTH.call, h: 22 }),
          }),
        })),
      ]
        .sort((a, b) => a.t - b.t)
        .map((x) => x.unit()),
    );

    // results: the deliverable, key figures and presented visuals, one linear column in arrival order
    const results: (Unit & { t: number })[] = [
      ...items.deliverables.map((d) => {
        const h = deliverableHeight(d);
        return {
          t: d.t,
          h,
          w: WIDTH.deliverable,
          emit: (x: number, y: number) =>
            add(
              {
                id: d.id,
                type: "deliverable",
                from: "cursor",
                urls: [],
                title: d.title,
                goal: d.goal,
                ...(d.preset ? { kind: findPreset(d.preset, S.presets)?.title ?? d.preset } : {}),
                ...(d.origin === "distilled" ? { distilled: true } : {}),
                bottom: d.bottom,
                steps: d.steps,
                progress: progressOf(d),
                rev: d.rev,
              },
              { x, y, w: WIDTH.deliverable, h },
            ),
        };
      }),
      ...items.figures.map((f) => ({
        t: f.t,
        h: figureHeight(f.value),
        w: WIDTH.figure,
        emit: (x: number, y: number) => {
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
            { x, y, w: WIDTH.figure, h: figureHeight(f.value) },
          );
        },
      })),
      ...items.visuals.map((sv) => {
        const size = visualSize(sv.visual);
        return {
          t: sv.t,
          h: size.h,
          w: size.w,
          emit: (x: number, y: number) => {
            const trace = visualTrace(S, sv);
            add(
              {
                id: sv.id,
                type: "visual",
                from: trace.refs.find((r) => r.trace.target)?.trace.target ?? "cursor",
                urls: trace.refs.map((r) => r.ref).filter((r) => !r.startsWith("tool:")),
                visual: sv.visual,
                trace,
                rev: sv.rev,
              },
              { x, y, ...size },
            );
          },
        };
      }),
    ].sort((a, b) => a.t - b.t);
    flow("results", results);

    return { placed, cols, extent, h: Math.max(bottom - y0, multi ? TURN_HEAD : 0) };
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
        ...(th.tokens ? { tokens: th.tokens } : {}),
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
export function buildScene(S: RunState, vt: number, opts?: SceneOptions): Scene {
  return new SceneBuilder().build(S, vt, opts);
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
  // an attached file feeds every place the agent read it
  for (const a of S.attachments) {
    if (!a.path) continue;
    for (const s of S.sources)
      if (s.url.startsWith("file:") && s.url.endsWith(`/${a.path}`))
        push(`e:att:${a.id}:${s.id}`, "feed", edgePath(byId.get(`att:${a.id}`), byId.get(s.id)), [s.url]);
  }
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
  for (const sv of S.visuals)
    for (const { ref, trace } of visualTrace(S, sv).refs) {
      if (!trace.target || (trace.level !== "read" && trace.level !== "computed")) continue;
      push(
        `e:vis:${sv.id}:${ref}`,
        "figure",
        edgePath(byId.get(trace.target), byId.get(sv.id)),
        ref.startsWith("tool:") ? [] : [ref],
      );
    }
  return E;
}

/** Smallest focus area, so focusing zooms in a little rather than onto a single card. */
export const FOCUS_MIN = { w: 960, h: 560 };
const FOCUS_REACH = 280;

/**
 * Where the work is happening: the lane the cursor is in (all its columns), a window around the cursor within its
 * turn, padded to at least FOCUS_MIN. Before anything happens, or while the cursor rests on the goal, the whole run.
 */
export function focusBounds(
  S: RunState,
  cursor: Scene["cursor"],
  bounds: Bounds,
  bands: Scene["bands"],
  lanes: Scene["lanes"],
): Bounds {
  if (!cursor.visible || S.cursor === "goal" || !bands.length) return bounds;
  // the lane under the cursor; past the last lane (an answer being written) is the results lane
  const used = LANE_ORDER.filter((l) => lanes[l].cols > 0);
  let lane = used[0];
  for (const l of used) if (cursor.x >= lanes[l].x) lane = l;
  if (!lane) return bounds;
  const { x, w } = lanes[lane];
  const x1 = lane === "results" ? bounds.x1 : x + w;
  const band = bands.find((b) => cursor.y >= b.y && cursor.y <= b.y + b.h) ?? bands.at(-1);
  const top = Math.max(band?.y ?? bounds.y0, cursor.y - FOCUS_REACH);
  const bottom = Math.min(band ? band.y + band.h : bounds.y1, cursor.y + FOCUS_REACH);
  return grow({ x0: x, y0: top, x1, y1: Math.max(bottom, top + 1) }, FOCUS_MIN, bounds);
}

/** Pads `b` around its centre to at least `min`, then keeps it inside `within` where it fits. */
function grow(b: Bounds, min: { w: number; h: number }, within: Bounds): Bounds {
  const pad = (lo: number, hi: number, size: number, wlo: number, whi: number): [number, number] => {
    const extra = Math.max(0, size - (hi - lo)) / 2;
    let a = lo - extra;
    let z = hi + extra;
    if (z - a <= whi - wlo) {
      if (a < wlo) [a, z] = [wlo, z + (wlo - a)];
      if (z > whi) [a, z] = [a - (z - whi), whi];
    }
    return [a, z];
  };
  const [x0, x1] = pad(b.x0, b.x1, min.w, within.x0, within.x1);
  const [y0, y1] = pad(b.y0, b.y1, min.h, within.y0, within.y1);
  return { x0, y0, x1, y1 };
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
