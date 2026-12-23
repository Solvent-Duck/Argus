// Layout + scene graph: RunState -> positioned, render-ready nodes and edges.
// Each user turn is a horizontal band, read left to right as one flow (`flow.ts` works out its links):
//   in: what set it off, then everything it searched and read, in one box that opens
//   do: its commits in order, each a box that opens to the actions behind it, then what is not committed yet, the
//       middle of a long stretch folded
//   out: its answer, what it made and changed, and what it set off beyond the turn
// and from there down to the trigger of the next. Finished turns of a long session fold to their commits.
// A sub-agent's call card is a frame: everything the sub-agent does is laid out inside it, nested to any depth,
// and a frame can collapse to its card. A card that is folded away has another that stands for it (`byId` finds it).
// SceneBuilder caches each band's nodes by the turn's revision counter, so unchanged bands keep their node
// objects (renderers can skip them) and only the active band is rebuilt.
// Renderers (DOM today, possibly WebGL later) consume `Scene` and never touch RunState.

import type { Bounds } from "./camera.ts";
import { type CursorStatus, cursorStatus, cursorVerb } from "./cursor.ts";
import { type BottomLine, type Deliverable, type Progress, progressOf, type Step } from "./deliverable.ts";
import type { AttachmentKind, Stance } from "./events.ts";
import { commitOf, type Next, type NextKind, namedBy, nextOf, type TriggerKind, triggerOf } from "./flow.ts";
import { findPreset } from "./presets.ts";
import { SpatialIndex } from "./spatial.ts";
import {
  type Control,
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

export type LaneName = "in" | "do" | "out";
export const LANE_ORDER: readonly LaneName[] = ["in", "do", "out"];
/** Lane widths. The three and their gaps fit a laptop's canvas beside the chat at a size you can read. */
export const LANE: Record<LaneName, number> = { in: 288, do: 372, out: 384 };
export const LANE_GAP = 56;
/** Widths of what goes in the output lane, where a visual can be narrower or wider. */
export const WIDTH = { figure: LANE.out, deliverable: LANE.out } as const;
/** Between turns: room for the line from one's output to the next one's trigger. */
export const BAND_GAP = 56;
/** The run's own line and the lane headings, above the first turn. */
const HEADER = 66;
const STEP_GAP = 16;
const ROW_GAP = 16;
const INTAKE_GAP = 8;
const OUT_GAP = 14;
/** more sources than this open in two columns, never more */
const INTAKE_COLUMN = 8;
/** a turn of more than `over` actions shows its first and last ones, the middle folded, so all of it stays in view */
export const FOLD = { over: 11, head: 2, tail: 5 } as const;
/** a session of up to this many turns shows them all open; in a longer one, only the latest is */
export const OPEN_TURNS = 3;
const DOT = { size: 8, pitch: 13 } as const;
const TRIGGER = { head: 38, line: 21, pad: 14, lines: 7, chars: 35 } as const;
const ANSWER = { head: 38, line: 22, gap: 9, pad: 14, max: 320, folded: 66, chars: 50 } as const;
const CHANGES = { head: 38, row: 24, pad: 12, rows: 8 } as const;
const NEXT_H = 54;
const CLAIM_H = 88;
/** room right of the output for the line to the next turn */
const MARGIN = 18;
/** How long a thought stays as a bubble before collapsing to a mark. */
export const THOUGHT_BUBBLE_MS = 3600;

/** Frame geometry: the sub-agent's card on top, its work below, inset by `pad`. */
export const FRAME = { head: 86, pad: 12, gap: 10, bottom: 12 } as const;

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
  /** the session that started this one */
  startedBy?: { id: string; title: string };
  /** sessions this one started, with when (on this run's clock) and how they stand */
  started?: readonly { id: string; title: string; t: number; status?: string }[];
}

/** What a turn did to one file, over all its edits. */
export interface FileChange {
  file: string;
  added: number;
  removed: number;
  created: boolean;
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
    | {
        /** what set a turn off: who or what, and what it said */
        type: "turn";
        n: number;
        text: string;
        /** lines of the text that show */
        lines: number;
        trigger: TriggerKind;
        by: string;
        current: boolean;
        /** one of several: it is numbered, and folds */
        many: boolean;
        open: boolean;
        /** the session that started it, to open */
        session?: string;
      }
    | { type: "answer"; text: string; state: "writing" | "done" }
    | { type: "changes"; files: FileChange[] }
    | {
        /** something the turn set going: a session, background work, a pull request, a schedule */
        type: "next";
        kind: NextKind;
        label: string;
        detail: string;
        count: number;
        status?: string;
        session?: string;
      }
    | {
        /** stands for what is folded away. `toggle` is the key that opens it (`SceneOptions.frames`) */
        type: "fold";
        toggle: string;
        label: string;
        detail: string;
        open: boolean;
      }
    | { type: "query"; label: string; status: Status; tool: string; results: number; read: number; summary: string }
    | { type: "dot"; read: boolean; title: string }
    | { type: "source"; domain: string; title: string; status: Status; origin: string; url: string; extract?: string }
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

/**
 * `start` trigger to first action · `feed` the sources to the first action · `used` read, and named by the action · `flow` one
 * action to the next · `result` to what it made · `pending` to an answer still coming · `spawn` to what it set off,
 * and from that to the turn it caused · `then` output to the next trigger
 */
export type EdgeKind =
  | "start"
  | "feed"
  | "used"
  | "flow"
  | "result"
  | "pending"
  | "spawn"
  | "then"
  | Exclude<Stance, "silent">
  | "figure"
  | "shared"
  | "consult";
export interface SceneEdge {
  id: string;
  kind: EdgeKind;
  d: string;
  urls: string[];
  /** the cards it joins, where it joins two */
  from?: string;
  to?: string;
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
  /** x origin and width of each lane, widest band wins */
  lanes: Record<LaneName, { x: number; w: number }>;
  /** the area of active work: the cursor's lane, near the cursor, within its turn. The whole run when idle. */
  focus: Bounds;
  /** the turn in hand, at a size that can be read: what the camera follows */
  now: Bounds;
}

/** Figure values are 24px mono: about 24 characters fit a line of the card. Long values wrap, up to 3 lines. */
const FIGURE_CHARS_PER_LINE = 24;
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
/** text width of the card: the lane less its padding (28), at a conservative width per character */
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
  if (x?.type === "todos") return 72 + 22 * Math.min(x.items.length, 8) + (x.items.length > 8 ? 22 : 0);
  if (x?.type === "questions") return Math.min(260, 48 + 62 * x.questions.length);
  if (x?.type === "plan") return 178;
  if (x?.type === "command") return 86;
  if (w.kind === "agent") return FRAME.head;
  if (x?.type === "consult") return x.reply ? 124 : 94;
  if (w.kind === "meta") return 40;
  return 64;
}

/** Markdown's own marks take room in the source and none in the answer as drawn. */
const plain = (md: string): string => md.replace(/```[^\n]*\n?|\*\*|`|^#+\s+/gm, "").replace(/\]\([^)]*\)/g, "]");
/** About how tall an answer draws at the lane's width, up to `max`; a longer one fades out at the bottom. */
export function answerHeight(md: string, max: number): number {
  let h = 0;
  for (const line of plain(md).trim().split("\n")) {
    h += line.trim() ? wrapText(line, ANSWER.chars).length * ANSWER.line : ANSWER.gap;
    if (h >= max) return max;
  }
  return h;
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
const noItems = (): BandItems => ({
  queries: [],
  sources: [],
  axes: [],
  work: [],
  figures: [],
  visuals: [],
  deliverables: [],
  attachments: [],
  markers: [],
});

/** What a turn was asked and what it said, from the conversation. */
interface TurnText {
  asked: string;
  /** when it began */
  t: number;
  thread?: string;
  answer: string;
  /** its latest words before the answer */
  saying: string;
}
function turnTexts(S: RunState): Map<number, TurnText> {
  const out = new Map<number, TurnText>();
  let turn = 0;
  for (const m of S.chat) {
    if (m.kind === "user") {
      turn++;
      out.set(turn, { asked: m.text, t: m.t, ...(m.thread ? { thread: m.thread } : {}), answer: "", saying: "" });
      continue;
    }
    // a run recorded without its prompt still has one turn
    let x = out.get(Math.max(1, turn));
    if (!x) {
      x = { asked: S.prompt, t: 0, answer: "", saying: "" };
      out.set(1, x);
    }
    if (m.kind === "answer") x.answer = m.text;
    else if (m.kind === "text") x.saying = m.text;
  }
  if (!out.size && S.prompt) out.set(1, { asked: S.prompt, t: 0, answer: "", saying: "" });
  return out;
}

const HEADS = [
  ["h:in", "in", "Trigger and sources"],
  ["h:do", "do", "Actions"],
  ["h:out", "out", "Output and what comes next"],
] as const;

/** A link between two cards of a band, before they have places. */
interface Link {
  id: string;
  kind: EdgeKind;
  from: string;
  to: string;
  urls: string[];
}
/** A band laid out with lane-relative x, before lanes get their origins. */
interface BandPlan {
  placed: { lane: LaneName | null; node: SceneNode }[];
  /** the card that stands for each one folded away */
  alias: Map<string, string>;
  links: Link[];
  /** the card that leads to the next turn, and what this turn set off with the names a later trigger may use */
  last: string;
  next: { id: string; refs: string[] }[];
  extent: Record<LaneName, number>;
  h: number;
}
interface Band {
  key: string;
  plan: BandPlan;
  originsKey: string;
  nodes: SceneNode[];
}

/** One item in a lane: a card plus anything drawn with it (a search's dots, a frame's contents). */
interface Unit {
  h: number;
  emit: (x: number, y: number) => void;
}
interface Item {
  id: string;
  t: number;
  unit: Unit;
  /** every node id that goes with it, for the card that stands for it when it is folded */
  ids: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const linesOf = (work: readonly Work[]): string => {
  let [added, removed] = [0, 0];
  for (const w of work)
    if (w.extra?.type === "diff" && w.status === "done") {
      added += w.extra.added;
      removed += w.extra.removed;
    }
  return added || removed ? `+${added} −${removed}` : "";
};
/** "22 commands · 10 edits · 2 failed": what a folded stretch of actions was. */
function sumUp(work: readonly Work[], other: number): string {
  const edits = work.filter((w) => w.extra?.type === "diff").length;
  const commands = work.filter((w) => w.extra?.type === "command").length;
  const agents = work.filter((w) => w.kind === "agent").length;
  const failed = work.filter((w) => w.status === "failed").length;
  const rest = work.length - edits - commands - agents + other;
  return [
    commands && plural(commands, "command"),
    edits && plural(edits, "edit"),
    agents && plural(agents, "sub-agent"),
    rest &&
      plural(rest, edits || commands || agents ? "other" : "step", edits || commands || agents ? "other" : "steps"),
    failed && `${failed} failed`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export class SceneBuilder {
  private cache = new Map<number, Band>();

  reset(): void {
    this.cache.clear();
  }

  build(S: RunState, vt: number, opts: SceneOptions = {}): Scene {
    const framesKey = opts.frames ? [...opts.frames].map(([k, v]) => `${k}:${+v}`).join(",") : "";
    const texts = turnTexts(S);

    // bucket items by turn
    const buckets = new Map<number, BandItems>();
    const bucket = (t: number) => {
      // what came before any prompt belongs to the first turn
      const turn = Math.max(1, t);
      let b = buckets.get(turn);
      if (!b) {
        b = noItems();
        buckets.set(turn, b);
      }
      return b;
    };
    for (const q of S.queries) bucket(q.turn).queries.push(q);
    for (const s of S.sources) if (s.turn) bucket(s.turn).sources.push(s);
    for (const a of S.axes) bucket(a.turn).axes.push(a);
    for (const w of S.work) bucket(w.turn).work.push(w);
    for (const f of S.figures) bucket(f.turn).figures.push(f);
    for (const v of S.visuals) bucket(v.turn).visuals.push(v);
    for (const d of S.deliverables) bucket(d.turn).deliverables.push(d);
    for (const a of S.attachments) bucket(a.turn).attachments.push(a);
    for (const m of S.markers) bucket(m.turn).markers.push(m);
    const turns = [...new Set([...buckets.keys(), ...texts.keys()])].sort((a, b) => a - b);
    const lastTurn = turns.at(-1) ?? 0;

    // sessions this one started, by the turn they were started in
    const began = new Map<number, NonNullable<SceneOptions["started"]>[number][]>();
    for (const c of opts.started ?? []) {
      const turn = turns.findLast((t) => (texts.get(t)?.t ?? 0) <= c.t) ?? turns[0];
      if (turn !== undefined) began.set(turn, [...(began.get(turn) ?? []), c]);
    }

    // plan each band (cached by its revision and position), then place lanes using the widest band
    const plans: { turn: number; y: number; band: Band }[] = [];
    let y = 0;
    for (const turn of turns) {
      const x = texts.get(turn) ?? { asked: "", t: 0, answer: "", saying: "" };
      const last = turn === lastTurn;
      // finished turns fold to a row, so a long session reads as a list with its current turn open at the end
      const open = opts.frames?.get(`turn:${turn}`) ?? (last || lastTurn <= OPEN_TURNS);
      const running = last && S.phase !== "done";
      const waiting = last ? [...S.controls.values()].filter((c) => c.status === "pending") : [];
      const sessions = began.get(turn) ?? [];
      const key = [
        S.bandRev[turn] ?? 0,
        y,
        last,
        open,
        running,
        lastTurn > 1,
        x.answer.length,
        x.saying.length,
        waiting.map((c) => c.id).join(","),
        sessions.map((c) => `${c.id}:${c.status}`).join(","),
        turn === turns[0] ? (opts.startedBy?.title ?? "") : "",
        framesKey,
      ].join("|");
      let band = this.cache.get(turn);
      if (!band || band.key !== key) {
        const plan = this.planBand(S, turn, buckets.get(turn) ?? noItems(), x, y, {
          open,
          running,
          many: lastTurn > 1,
          last,
          first: turn === turns[0],
          waiting,
          sessions,
          opts,
        });
        band = { key, plan, originsKey: "", nodes: [] };
        this.cache.set(turn, band);
      }
      plans.push({ turn, y, band });
      y += band.plan.h + BAND_GAP;
    }
    for (const t of this.cache.keys()) if (!turns.includes(t)) this.cache.delete(t);

    const lanes = {} as Scene["lanes"];
    let x = 0;
    for (const lane of LANE_ORDER) {
      const w = Math.max(LANE[lane], ...plans.map((p) => p.band.plan.extent[lane]));
      lanes[lane] = { x, w };
      x += w + LANE_GAP;
    }
    const width = x - LANE_GAP;
    const originsKey = LANE_ORDER.map((l) => lanes[l].x).join(",");

    const nodes: SceneNode[] = [];
    const bands: Scene["bands"] = [];
    const alias = new Map<string, string>();
    for (const { turn, y: by, band } of plans) {
      if (band.originsKey !== originsKey) {
        band.nodes = band.plan.placed.map(({ lane, node }) => (lane ? { ...node, x: node.x + lanes[lane].x } : node));
        band.originsKey = originsKey;
      }
      nodes.push(...band.nodes);
      for (const [k, v] of band.plan.alias) alias.set(k, v);
      bands.push({ turn, y: by, h: band.plan.h });
    }

    // the run's own line, above everything: who ran it, how long it took, what it cost
    nodes.unshift({
      id: "goal",
      type: "goal",
      urls: [],
      x: 0,
      y: -HEADER,
      w: width,
      h: 24,
      prompt: turns.length ? "" : S.prompt,
      phase: S.phase,
      model: S.model,
      elapsedMs: S.phase === "done" && S.endedAt != null ? S.endedAt - S.startedAt : null,
      turns: S.turns,
      usage: { output: S.tokens.output, context: S.tokens.context, costUsd: S.costUsd },
    });
    if (turns.length)
      for (const [id, lane, label] of HEADS)
        nodes.push({ id, type: "colhead", urls: [], label, x: lanes[lane].x, y: -30, w: lanes[lane].w, h: 16 });

    const byId = new Map(nodes.map((n) => [n.id, n]));
    // whatever points at a card that is folded away finds the one that stands for it
    for (const [k, v] of alias) {
      const n = byId.get(v);
      if (n && !byId.has(k)) byId.set(k, n);
    }
    this.addThoughts(S, vt, nodes, byId, alias);
    const bounds = contentBounds(nodes);
    const cursor = cursorPos(S, byId, lastTurn);
    const status = cursorStatus(S, vt);
    const cursors: SceneCursor[] = [
      { actor: opts.actor ?? "agent", node: S.cursor, ...cursor, verb: cursorVerb(S, status), status, since: S.lastT },
    ];
    return {
      nodes,
      edges: buildEdges(S, byId, plans, texts, lanes),
      byId,
      index: new SpatialIndex(nodes.filter((n) => n.type !== "thought")),
      cursor,
      cursors,
      bounds,
      bands,
      lanes,
      focus: focusBounds(S, cursor, bounds, bands, lanes),
      now: nowBounds(S, cursor, bounds, bands),
    };
  }

  private planBand(
    S: RunState,
    turn: number,
    items: BandItems,
    text: TurnText,
    y0: number,
    o: {
      open: boolean;
      running: boolean;
      many: boolean;
      first: boolean;
      last: boolean;
      waiting: Control[];
      sessions: NonNullable<SceneOptions["started"]>;
      opts: SceneOptions;
    },
  ): BandPlan {
    const placed: BandPlan["placed"] = [];
    const alias: BandPlan["alias"] = new Map();
    const links: Link[] = [];
    const next: BandPlan["next"] = [];
    const extent: BandPlan["extent"] = { in: 0, do: 0, out: 0 };
    const opts = o.opts;
    let lane: LaneName | null = null;
    const add = (n: Unplaced, r: Rect) => placed.push({ lane, node: { ...r, turn, ...n } as SceneNode });
    const link = (kind: EdgeKind, from: string, to: string, urls: string[] = [], tag = "") =>
      links.push({ id: `e:${kind}:${from}:${to}${tag}`, kind, from, to, urls });
    let bottom = y0;

    // ---------- cards ----------

    // Sub-agent work goes inside its frame: everything whose scope is an agent call in this band.
    const frameIds = new Set(items.work.filter((w) => w.kind === "agent").map((w) => w.toolId));
    const framed = (scope: string) => scope !== "main" && frameIds.has(scope);
    const kids = new Map<string, { t: number; ids: () => string[]; unit: (w: number) => Unit }[]>();

    // a search's results as dots at the end of its second line, filled where one was read
    const dotsOf = (q: RunState["queries"][number], w: number) => q.results.slice(0, Math.floor((w - 160) / DOT.pitch));
    const queryUnit = (q: RunState["queries"][number], w: number): Unit => {
      const h = 54;
      return {
        h,
        emit: (x, y) => {
          const isRead = (r: { url: string }) => !!S.srcByUrl.get(r.url)?.read;
          add(
            {
              id: q.id,
              type: "query",
              from: "cursor",
              urls: q.results.map((r) => r.url),
              toolIds: [q.toolId],
              scope: q.scope,
              label: q.label,
              status: q.status,
              tool: q.tool,
              results: q.results.length,
              read: q.results.filter(isRead).length,
              summary: q.summary,
              ...(q.tokens ? { tokens: q.tokens } : {}),
            },
            { x, y, w, h },
          );
          dotsOf(q, w).forEach((r, i, all) => {
            add(
              {
                id: r.id,
                type: "dot",
                from: q.id,
                urls: [r.url],
                read: isRead(r),
                title: `${r.title} · ${domainOf(r.url)}`,
              },
              { x: x + w - 13 - (all.length - i) * DOT.pitch, y: y + 34, w: DOT.size, h: DOT.size },
            );
          });
        },
      };
    };

    const sourceUnit = (s: RunState["sources"][number], w: number): Unit => {
      const h = 54;
      return {
        h,
        emit: (x, y) =>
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
              ...(s.extract ? { extract: s.extract } : {}),
              ...(s.tokens ? { tokens: s.tokens } : {}),
            },
            { x, y, w, h },
          ),
      };
    };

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
    const callUnit = (w: Work, width: number): Unit => {
      if (w.kind === "agent") return frameUnit(w, width);
      const h = callHeight(w);
      return { h, emit: (x, y) => add(callNode(w), { x, y, w: width, h }) };
    };

    /** A sub-agent's frame: its card, then its work stacked inside in arrival order, nested frames included. */
    const frameUnit = (w: Work, width: number): Unit => {
      const task = S.tasks.get(w.toolId);
      const children = (kids.get(w.toolId) ?? []).sort((a, b) => a.t - b.t);
      const depth = task?.depth ?? 1;
      const status: TaskStatus =
        task?.status ?? (w.status === "pending" ? "running" : w.status === "failed" ? "failed" : "completed");
      const expanded = children.length > 0 && (opts.frames?.get(w.id) ?? frameExpandedByDefault(depth, status));
      const units = expanded ? children.map((c) => c.unit(width - 2 * FRAME.pad)) : [];
      if (!expanded) for (const c of children) for (const id of c.ids()) alias.set(id, w.id);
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
    const inside = (w: Work): string[] => [w.id, ...(kids.get(w.toolId) ?? []).flatMap((c) => c.ids())];
    const withDots = (q: RunState["queries"][number]) => [q.id, ...q.results.map((r) => r.id)];
    const adopt = (scope: string, t: number, ids: () => string[], unit: (w: number) => Unit) =>
      kids.set(scope, [...(kids.get(scope) ?? []), { t, ids, unit }]);
    for (const q of items.queries)
      if (framed(q.scope))
        adopt(
          q.scope,
          q.t,
          () => withDots(q),
          (w) => queryUnit(q, w),
        );
    for (const s of items.sources)
      if (framed(s.scope))
        adopt(
          s.scope,
          s.t ?? 0,
          () => [s.id],
          (w) => sourceUnit(s, w),
        );
    for (const w of items.work)
      if (framed(w.scope))
        adopt(
          w.scope,
          w.t,
          () => inside(w),
          (x) => callUnit(w, x),
        );

    const foldUnit = (
      n: { id: string; toggle: string; label: string; detail: string; open?: boolean; urls?: string[] },
      w: number,
    ): Unit => {
      // one that only closes what is open says so in a line
      const h = n.open && !n.detail ? 30 : 54;
      return { h, emit: (x, y) => add({ urls: [], ...n, type: "fold", open: !!n.open }, { x, y, w, h }) };
    };

    // ---------- the actions, in order: calls, claims weighed, and where the context was compacted ----------

    type Step = Item & { work: Work | null };
    const steps: Step[] = [
      ...items.work
        .filter((w) => !framed(w.scope))
        .map((w): Step => ({ id: w.id, t: w.t, work: w, ids: inside(w), unit: callUnit(w, LANE.do) })),
      ...items.axes.map(
        (a): Step => ({
          id: a.id,
          t: a.t,
          work: null,
          ids: [a.id],
          unit: {
            h: CLAIM_H,
            emit: (x, y) => {
              const tally = stanceTally(S, a.text);
              add(
                { id: a.id, type: "choice", from: "cursor", urls: tally.urls, text: a.text, tally },
                { x, y, w: LANE.do, h: CLAIM_H },
              );
            },
          },
        }),
      ),
      ...items.markers.map(
        (m): Step => ({
          id: m.id,
          t: m.t,
          work: null,
          ids: [m.id],
          unit: {
            h: 24,
            emit: (x, y) =>
              add({ id: m.id, type: "marker", urls: [], kind: m.kind, text: m.text }, { x, y, w: LANE.do, h: 24 }),
          },
        }),
      ),
    ].sort((a, b) => a.t - b.t);

    // ---------- what it took in: files given, searches and reads ----------

    const mainSources = items.sources.filter((s) => !framed(s.scope));
    const named = namedBy(mainSources, steps);
    const given = items.attachments.map((a): Item => {
      const h = a.kind === "image" ? 118 : 54;
      return {
        id: `att:${a.id}`,
        t: Number.NEGATIVE_INFINITY,
        ids: [`att:${a.id}`],
        unit: {
          h,
          emit: (x, y) =>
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
              { x, y, w: LANE.in, h },
            ),
        },
      };
    });
    /** `named`: the action that names it, by position, or -1 */
    type Intake = Item & { named: number; urls: string[]; read: boolean };
    const intake: Intake[] = [
      ...items.queries
        .filter((q) => !framed(q.scope))
        .map(
          (q): Intake => ({
            id: q.id,
            t: q.t,
            ids: withDots(q),
            named: -1,
            urls: [],
            read: false,
            unit: queryUnit(q, LANE.in),
          }),
        ),
      ...mainSources.map(
        (s, i): Intake => ({
          id: s.id,
          t: s.t ?? 0,
          ids: [s.id],
          named: named[i] ?? -1,
          urls: [s.url],
          read: true,
          unit: sourceUnit(s, LANE.in),
        }),
      ),
    ].sort((a, b) => a.t - b.t);

    // ---------- the actions as rows: a commit is one, and so is the rest of a finished turn; a long stretch folds its middle ----------

    const hideAll = !o.open && steps.length + intake.length > 0;
    const reads = intake.filter((x) => x.read).length;
    const searches = intake.length - reads;
    const shown: { id: string; unit: Unit }[] = [];
    /** One card in place of some steps, which it stands for unless it is open. */
    const box = (gone: readonly Step[], n: Parameters<typeof foldUnit>[0]) => {
      if (!n.open) for (const g of gone) for (const x of g.ids) alias.set(x, n.id);
      shown.push({ id: n.id, unit: foldUnit(n, LANE.do) });
    };
    const workIn = (list: readonly Step[]) => list.flatMap((g) => (g.work ? [g.work] : []));
    let start = 0;
    steps.forEach((s, i) => {
      const subject = s.work && commitOf(s.work);
      if (!subject) return;
      const group = steps.slice(start, i + 1);
      start = i + 1;
      const work = workIn(group);
      const failed = work.filter((w) => w.status === "failed").length;
      const id = `commit:${s.id}`;
      // one that is waiting on you is never out of sight
      const open = opts.frames?.get(id) ?? work.some((w) => w.waiting);
      const detail = [plural(group.length, "step"), linesOf(work), failed && `${failed} failed`];
      box(group, { id, toggle: id, label: subject, detail: detail.filter(Boolean).join(" · "), open });
      if (open) shown.push(...group);
    });
    const rest = steps.slice(start);
    const id = `fold:${turn}`;
    const more = (list: readonly Step[], reading: (string | number)[] = []) => {
      const work = workIn(list);
      return {
        label:
          list.length < steps.length
            ? `${list.length} more action${list.length === 1 ? "" : "s"}`
            : plural(list.length, "action"),
        detail: [sumUp(work, list.length - work.length), ...reading].filter(Boolean).join(" · "),
      };
    };
    if (hideAll) {
      // a finished turn: its commits, and the rest of it as one more card
      const reading = [
        reads && `read ${plural(reads, "source")}`,
        searches && plural(searches, "search", "searches"),
      ].map((x) => x || "");
      if (rest.length) box(rest, { id, toggle: `turn:${turn}`, ...more(rest, reading) });
      const last = shown.at(-1)?.id;
      if (last) for (const x of intake) for (const k of x.ids) alias.set(k, last);
    } else if (rest.length <= FOLD.over) shown.push(...rest);
    else {
      const middle = rest.slice(FOLD.head, -FOLD.tail);
      const open = opts.frames?.get(id) ?? false;
      shown.push(...rest.slice(0, FOLD.head));
      box(middle, { id, toggle: id, ...(open ? { label: "Show fewer actions", detail: "", open } : more(middle)) });
      if (open) shown.push(...middle);
      shown.push(...rest.slice(-FOLD.tail));
    }
    // a turn that only read has nothing to fold into: its reads are the row
    if (hideAll && !steps.length) {
      for (const x of intake) for (const k of x.ids) alias.set(k, id);
      shown.push({
        id,
        unit: foldUnit(
          { id, toggle: `turn:${turn}`, label: `Read ${plural(intake.length, "source")}`, detail: "" },
          LANE.do,
        ),
      });
    }

    // ---------- left: what set it off ----------

    const trigger = triggerOf(text.asked, {
      ...(o.first && opts.startedBy ? { startedBy: opts.startedBy.title } : {}),
      ...(text.thread ? { asker: "A teammate" } : {}),
    });
    const lines = wrapText(trigger.text, TRIGGER.chars, o.open ? TRIGGER.lines : 2).length;
    const th = TRIGGER.head + lines * TRIGGER.line + TRIGGER.pad;
    lane = "in";
    add(
      {
        id: `turn:${turn}`,
        type: "turn",
        urls: [],
        n: turn,
        text: trigger.text,
        lines,
        trigger: trigger.kind,
        by: trigger.label,
        current: o.last,
        many: o.many,
        open: o.open,
        ...(o.first && opts.startedBy ? { session: opts.startedBy.id } : {}),
      },
      { x: 0, y: y0, w: LANE.in, h: th },
    );
    bottom = Math.max(bottom, y0 + th);

    // ---------- under it: what you gave it, then its sources in one box ----------

    let yl = y0 + th + ROW_GAP;
    const first = shown[0]?.id;
    const putIn = (u: Unit, x = 0, y = yl) => {
      u.emit(x, y);
      bottom = Math.max(bottom, y + u.h);
      return y + u.h + INTAKE_GAP;
    };
    if (o.open)
      for (const x of given) {
        yl = putIn(x.unit);
        if (first) link("feed", x.id, first);
      }
    else if (first) for (const x of given) alias.set(x.id, first);
    const sources = `sources:${turn}`;
    if (!hideAll && intake.length) {
      const open = opts.frames?.get(sources) ?? false;
      const cols = open && intake.length > INTAKE_COLUMN ? 2 : 1;
      const w = cols * LANE.in + (cols - 1) * INTAKE_GAP;
      const detail = [reads && `${reads} read`, searches && plural(searches, "search", "searches")];
      yl = putIn(
        foldUnit(
          {
            id: sources,
            toggle: sources,
            label: "Sources",
            detail: detail.filter(Boolean).join(" · "),
            open,
            // pointing at a sentence lights the box while what it cites is inside
            urls: open ? [] : intake.flatMap((x) => x.urls),
          },
          w,
        ),
      );
      if (!open) for (const x of intake) for (const k of x.ids) alias.set(k, sources);
      else {
        extent.in = w;
        const rows = Math.ceil(intake.length / cols);
        const top = yl;
        intake.forEach((x, i) => {
          const y = i % rows ? yl : top;
          yl = putIn(x.unit, Math.floor(i / rows) * (LANE.in + INTAKE_GAP), y);
        });
        // a long list can be closed from its end too
        yl = top + rows * (54 + INTAKE_GAP);
        if (cols > 1)
          putIn(foldUnit({ id: `${sources}:end`, toggle: sources, label: "Close sources", detail: "", open }, w));
      }
    }

    // ---------- the rows ----------

    let yr = y0;
    let prev: string | null = null;
    const at = new Map<string, number>();
    lane = "do";
    for (const row of shown) {
      row.unit.emit(0, yr);
      at.set(row.id, yr);
      bottom = Math.max(bottom, yr + row.unit.h);
      yr += row.unit.h + STEP_GAP;
      if (prev) link("flow", prev, row.id);
      else link("start", `turn:${turn}`, row.id);
      prev = row.id;
    }
    if (first && !hideAll && intake.length) link("feed", sources, first);
    // a file it read, to the action that names it
    if (!hideAll)
      for (const x of intake) {
        const s = steps[x.named];
        if (s) link("used", x.id, s.id, x.urls);
      }

    // ---------- right: what came of it ----------

    let yo = y0;
    lane = "out";
    /** `beside`: the action it came from, to sit level with where there is room */
    const putOut = (u: Unit & { w: number }, beside = "") => {
      yo = Math.max(yo, at.get(alias.get(beside) ?? beside) ?? y0);
      u.emit(0, yo);
      extent.out = Math.max(extent.out, u.w);
      bottom = Math.max(bottom, yo + u.h);
      yo += u.h + OUT_GAP;
    };
    const answer = text.answer || (o.running ? text.saying : "");
    const answerId = `answer:${turn}`;
    let lead = prev ?? `turn:${turn}`;
    const writing = o.running && !text.answer;
    const answers = !!answer || o.running;
    const putAnswer = (beside = "") => {
      const h = answer ? ANSWER.head + answerHeight(answer, o.open ? ANSWER.max : ANSWER.folded) + ANSWER.pad : 64;
      const state = text.answer ? "done" : "writing";
      putOut(
        {
          w: LANE.out,
          h,
          emit: (x, y) =>
            add(
              { id: answerId, type: "answer", from: "cursor", urls: [], text: answer, state },
              { x, y, w: LANE.out, h },
            ),
        },
        beside,
      );
      link(writing ? "pending" : "result", prev ?? (hideAll || !intake.length ? `turn:${turn}` : sources), answerId);
      lead = answerId;
    };
    // an answer leads what the turn made; one still being written is beside the action in hand, below the rest
    if (answers && !writing) putAnswer();
    if (o.open) {
      const results: { t: number; w: number; h: number; emit: Unit["emit"] }[] = [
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
            ...size,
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
      for (const r of results) putOut(r);
    }

    // the files it left changed, added up over every edit
    const files = new Map<string, FileChange>();
    let lastEdit = "";
    for (const w of items.work) {
      if (w.extra?.type !== "diff" || w.status !== "done") continue;
      const f = files.get(w.extra.file) ?? { file: w.extra.file, added: 0, removed: 0, created: false };
      files.set(w.extra.file, {
        ...f,
        added: f.added + w.extra.added,
        removed: f.removed + w.extra.removed,
        created: f.created || !!w.extra.created,
      });
      lastEdit = w.id;
    }
    if (files.size && o.open) {
      const list = [...files.values()].sort((a, b) => b.added + b.removed - (a.added + a.removed));
      const id = `changes:${turn}`;
      const rows = Math.min(list.length, CHANGES.rows) + (list.length > CHANGES.rows ? 1 : 0);
      const h = CHANGES.head + rows * CHANGES.row + CHANGES.pad;
      putOut({
        w: LANE.out,
        h,
        emit: (x, y) => add({ id, type: "changes", from: lastEdit, urls: [], files: list }, { x, y, w: LANE.out, h }),
      });
      link("result", lastEdit, id);
    }

    // what it set going beyond this turn
    const ahead: { from: string; next: Next; n: number; session?: string; status?: string }[] = [];
    for (const w of items.work) {
      if (w.scope !== "main" && framed(w.scope)) continue;
      const task = S.tasks.get(w.toolId);
      const found = nextOf(w, S.tools.get(w.toolId)?.input);
      if (w.kind === "agent" && task?.background)
        found.push({
          kind: "background",
          label: task.description || w.label,
          detail: "Sub-agent",
          refs: [],
        });
      for (const next of found) {
        const same = ahead.find((x) => x.next.kind === next.kind && x.next.label === next.label);
        if (same) {
          same.n++;
          same.from = w.id;
          same.next = { ...next, refs: [...new Set([...same.next.refs, ...next.refs])] };
        } else ahead.push({ from: w.id, next, n: 1 });
      }
    }
    for (const c of o.sessions) {
      // the call that started it says so already: that card becomes the way to the session
      const same = ahead.find((x) => x.next.kind === "session" && !x.session && x.next.label === c.title);
      const from = items.work.findLast((w) => w.t <= c.t && !framed(w.scope))?.id ?? lead;
      if (same) Object.assign(same, { session: c.id, status: c.status });
      else
        ahead.push({
          from,
          next: { kind: "session", label: c.title, detail: "Session it started", refs: [c.id] },
          n: 1,
          session: c.id,
          ...(c.status ? { status: c.status } : {}),
        });
    }
    for (const c of o.waiting)
      ahead.push({
        from: c.toolUseId ? `w:${c.toolUseId}` : lead,
        next: { kind: "waiting", label: "Waiting for you", detail: c.tool, refs: [] },
        n: 1,
      });
    // in the order of the actions they came from, so none has to reach past another
    const order = new Map(shown.map((r, i) => [r.id, i]));
    const place = (id: string) => order.get(alias.get(id) ?? id) ?? -1;
    ahead.sort((a, b) => place(a.from) - place(b.from));
    ahead.forEach((x, i) => {
      const id = `next:${turn}:${i}`;
      const card: Unit & { w: number } = {
        w: LANE.out,
        h: NEXT_H,
        emit: (a, b) =>
          add(
            {
              id,
              type: "next",
              from: x.from,
              urls: [],
              kind: x.next.kind,
              label: x.next.label,
              detail: x.next.detail,
              count: x.n,
              ...(x.session ? { session: x.session } : {}),
              ...(x.status ? { status: x.status } : {}),
            },
            { x: a, y: b, w: LANE.out, h: NEXT_H },
          ),
      };
      putOut(card, x.from);
      link("spawn", x.from, id);
      // a notice about it can name the call itself
      next.push({ id, refs: [...x.next.refs, x.from.replace(/^w:/, "")] });
    });
    if (writing) putAnswer(prev ?? "");

    return { placed, alias, links, last: lead, next, extent, h: bottom - y0 };
  }

  /** Thoughts: a bubble while fresh, then a small mark beside what the agent was doing. */
  private addThoughts(
    S: RunState,
    vt: number,
    nodes: SceneNode[],
    byId: Map<string, SceneNode>,
    alias: ReadonlyMap<string, string>,
  ): void {
    const perAnchor = new Map<string, number>();
    const start = byId.get(`turn:${S.turns || 1}`) ?? byId.get("goal");
    S.thoughts.forEach((th, i) => {
      // what was thought at a step that is folded away is folded with it
      if (alias.has(th.anchor)) return;
      const anc = th.anchor === "goal" ? start : (byId.get(th.anchor) ?? start);
      if (!anc) return;
      const k = perAnchor.get(anc.id) ?? 0;
      perAnchor.set(anc.id, k + 1);
      const fresh = vt - th.t < THOUGHT_BUBBLE_MS && i === S.thoughts.length - 1 && S.phase !== "done";
      const n: SceneNode = {
        id: th.id,
        type: "thought",
        urls: [],
        text: th.text,
        fresh,
        ...(th.tokens ? { tokens: th.tokens } : {}),
        x: fresh ? anc.x + anc.w + 12 : anc.x - 14,
        y: fresh ? anc.y - 4 : anc.y + 6 + k * 11,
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

function contentBounds(nodes: SceneNode[]): Bounds {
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
  return { x0, y0, x1: x1 + (nodes.some((n) => n.type === "turn" && n.many) ? MARGIN : 0), y1: y1 + 30 };
}

function buildEdges(
  S: RunState,
  byId: Map<string, SceneNode>,
  plans: readonly { turn: number; y: number; band: Band }[],
  texts: ReadonlyMap<number, TurnText>,
  lanes: Scene["lanes"],
): SceneEdge[] {
  const E: SceneEdge[] = [];
  const have = new Set<string>();
  const push = (id: string, kind: EdgeKind, d: string | null, urls: string[], a?: SceneNode, b?: SceneNode) => {
    if (d) E.push({ id, kind, d, urls, ...(a ? { from: a.id } : {}), ...(b ? { to: b.id } : {}) });
  };
  /** Two folded ends can meet in one card, or repeat a line already there: those say nothing. */
  const between = (id: string, kind: EdgeKind, from: string, to: string, urls: string[]) => {
    const a = byId.get(from);
    const b = byId.get(to);
    if (!a || !b || a === b || have.has(`${a.id}>${b.id}`)) return;
    have.add(`${a.id}>${b.id}`);
    push(id, kind, kind === "flow" ? spinePath(a, b) : edgePath(a, b), urls, a, b);
  };

  // an attached file feeds every place the agent read it
  for (const a of S.attachments) {
    if (!a.path) continue;
    for (const s of S.sources)
      if (s.url.startsWith("file:") && s.url.endsWith(`/${a.path}`))
        push(`e:att:${a.id}:${s.id}`, "feed", sidePath(byId.get(`att:${a.id}`), byId.get(s.id)), [s.url]);
  }
  for (const s of S.sources)
    for (const a of S.axes) {
      const v = s.stance[a.text];
      if (v && v !== "silent") {
        const [from, to] = [byId.get(s.id), byId.get(a.id)];
        // from the box its source is folded in, one line says it
        if (from?.type === "fold") between(`e:st:${from.id}:${a.id}`, "feed", from.id, a.id, []);
        else {
          if (from && to) have.add(`${from.id}>${to.id}`);
          push(`e:st:${s.id}:${a.id}`, v, edgePath(from, to), [s.url], from, to);
        }
      }
    }
  // after the stances, whose line also says the source was read for the claim
  for (const { band } of plans) for (const l of band.plan.links) between(l.id, l.kind, l.from, l.to, l.urls);
  for (const f of S.figures) {
    if (f.ref.startsWith("tool:")) between(`e:fig:${f.id}`, "result", `w:${f.ref.slice(5)}`, f.id, []);
    else if (S.srcByUrl.get(f.ref)?.read) between(`e:fig:${f.id}`, "figure", `s:${f.ref}`, f.id, [f.ref]);
  }
  for (const sv of S.visuals)
    for (const { ref, trace } of visualTrace(S, sv).refs) {
      if (!trace.target || (trace.level !== "read" && trace.level !== "computed")) continue;
      const made = ref.startsWith("tool:");
      between(`e:vis:${sv.id}:${ref}`, made ? "result" : "figure", trace.target, sv.id, made ? [] : [ref]);
    }

  // from each turn to the next: what it set off, where the next trigger names it, else its output
  plans.forEach(({ turn, band }, i) => {
    const after = plans[i + 1];
    if (!after) return;
    const asked = texts.get(after.turn)?.asked ?? "";
    const source = plans
      .slice(0, i + 1)
      .flatMap((p) => p.band.plan.next)
      .findLast((n) => n.refs.some((r) => asked.includes(r)));
    const a = byId.get(source?.id ?? band.plan.last);
    const b = byId.get(`turn:${after.turn}`);
    if (!a || !b) return;
    // out past the output, or down from an action nothing came of; across between the turns; into the trigger from above
    const out = a.x >= lanes.out.x;
    const x1 = out ? lanes.out.x + lanes.out.w + MARGIN : a.x + 28;
    const y1 = out ? a.y + Math.min(a.h / 2, 60) : a.y + a.h;
    const ym = b.y - BAND_GAP / 2;
    const x2 = b.x + 28;
    push(
      `e:then:${turn}`,
      source ? "spawn" : "then",
      `M${out ? a.x + a.w : x1},${y1} L${x1},${y1} L${x1},${ym} L${x2},${ym} L${x2},${b.y}`,
      [],
      a,
      b,
    );
  });
  return E;
}

/** Down from one action to the next, along the left of the stream. */
const spinePath = (a: Rect, b: Rect): string => `M${a.x + 22},${a.y + a.h} L${b.x + 22},${b.y}`;
/** Between two cards of the same lane, out and back on the left. */
function sidePath(a: Rect | undefined, b: Rect | undefined): string | null {
  if (!a || !b) return null;
  const y1 = a.y + a.h / 2;
  const y2 = b.y + b.h / 2;
  return `M${a.x},${y1} C${a.x - 24},${y1} ${b.x - 24},${y2} ${b.x},${y2}`;
}

/** The most of a turn that following frames at once, so its cards stay at a size you can read. */
export const NOW_H = 820;
/** The turn in hand: all of it where it fits, else its start once it is over, or the part being worked on. */
function nowBounds(S: RunState, cursor: Scene["cursor"], bounds: Bounds, bands: Scene["bands"]): Bounds {
  const band = bands.at(-1);
  if (!band) return bounds;
  const y0 = bands.length === 1 ? bounds.y0 : band.y - 34;
  const y1 = band.y + band.h + 30;
  if (y1 - bounds.y0 <= NOW_H) return { ...bounds, y1 };
  if (y1 - y0 <= NOW_H) {
    // it leaves room: the turns before it that fit whole are shown too
    const first = bands.find((b) => b.y - 34 >= y1 - NOW_H) ?? band;
    return { ...bounds, y0: first.y - 34, y1 };
  }
  if (S.phase === "done") return { ...bounds, y0, y1: y0 + NOW_H };
  const top = Math.min(Math.max(y0, cursor.y - NOW_H * 0.7), y1 - NOW_H);
  return { ...bounds, y0: top, y1: top + NOW_H };
}

/** Smallest focus area, so focusing zooms in a little rather than onto a single card. */
export const FOCUS_MIN = { w: 760, h: 460 };
const FOCUS_REACH = 260;

/**
 * Where the work is happening: the lane the cursor is in, a window around the cursor within its turn, padded to at
 * least FOCUS_MIN. Before anything happens, or while the cursor rests on the goal, the whole run.
 */
export function focusBounds(
  S: RunState,
  cursor: Scene["cursor"],
  bounds: Bounds,
  bands: Scene["bands"],
  lanes: Scene["lanes"],
): Bounds {
  if (!cursor.visible || S.cursor === "goal" || !bands.length) return bounds;
  let lane: LaneName = "in";
  for (const l of LANE_ORDER) if (cursor.x >= lanes[l].x) lane = l;
  const { x, w } = lanes[lane];
  const band = bands.find((b) => cursor.y >= b.y && cursor.y <= b.y + b.h) ?? bands.at(-1);
  const top = Math.max(band?.y ?? bounds.y0, cursor.y - FOCUS_REACH);
  const bottom = Math.min(band ? band.y + band.h : bounds.y1, cursor.y + FOCUS_REACH);
  return grow({ x0: x, y0: top, x1: x + w, y1: Math.max(bottom, top + 1) }, FOCUS_MIN, bounds);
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

/** On the lower right corner of the card, where it covers none of the text. */
function cursorPos(S: RunState, byId: Map<string, SceneNode>, turn: number): Scene["cursor"] {
  const start = byId.get(`turn:${turn}`) ?? byId.get("goal");
  const at =
    (S.cursor === "chat" ? byId.get(`answer:${turn}`) : S.cursor === "goal" ? start : byId.get(S.cursor)) ?? start;
  const r = at ?? { x: 0, y: 0, w: 0, h: 0 };
  // a frame is as tall as its work: the cursor goes on its card
  const h = at?.type === "call" && at.frame ? Math.min(r.h, FRAME.head) : r.h;
  return { x: r.x + Math.max(0, r.w - 30), y: r.y + Math.max(0, h - 10), visible: S.seq > 0 };
}
