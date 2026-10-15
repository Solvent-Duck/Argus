// The Glance view: the same run as a sequence of steps, one at a time, instead of one canvas.
// Each user turn becomes a few steps (searching, reading, weighing, working, results, answer) in the
// order they first happened. Steps only move forward: when the agent goes back to an earlier kind of
// work, the current step stays and says so ("+2 searches"), so the view never flickers backwards.
// Renderers consume `StageScene`, never `RunState`.

import type { AttachmentKind, ControlKind } from "./events.ts";
import {
  type Control,
  type FigureTrace,
  figureTrace,
  type RunState,
  type StanceTally,
  type Status,
  stanceTally,
  type VisualTrace,
  visualTrace,
} from "./state.ts";
import { stripMarkers } from "./text.ts";
import type { CallKind } from "./tools.ts";
import type { Visual } from "./visual.ts";

export type StageKind = "inputs" | "search" | "read" | "weigh" | "act" | "results" | "answer" | "control";

export type StageItem =
  | { type: "file"; id: string; name: string; bytes: number; kind: AttachmentKind | undefined }
  | { type: "query"; id: string; label: string; status: Status; results: number }
  | { type: "source"; id: string; url: string; domain: string; title: string; status: Status }
  | { type: "claim"; id: string; text: string; tally: StanceTally }
  | { type: "calls"; id: string; kind: CallKind; label: string; count: number; pending: number; latest: string }
  | { type: "visual"; id: string; visual: Visual; trace: VisualTrace; rev: number }
  | { type: "figure"; id: string; label: string; value: string; trace: FigureTrace }
  | { type: "answer"; id: string; text: string }
  | { type: "control"; id: string; control: Control };

export interface Stage {
  /** `${turn}:${kind}`, or `${turn}:control:${control id}` */
  id: string;
  turn: number;
  kind: StageKind;
  /** "active" while the agent is on it, "waiting" while it waits for you, "done" otherwise */
  status: "active" | "waiting" | "done";
  /** "Searching 18 sources", "Read 16 sources" */
  title: string;
  /** a secondary line: "6 searches", "3 support · 1 against" */
  sub: string;
  /** how many things the step covers; `items` may hold fewer */
  count: number;
  t: number;
  doneT: number | null;
  items: StageItem[];
  /** earlier kinds of work that happened during this step: "+2 searches" */
  aside: string;
  /** the agent's latest thought, while it is fresh */
  thought: string;
}

export interface StageTurn {
  turn: number;
  prompt: string;
  stageIds: string[];
  done: boolean;
}

export interface StageScene {
  stages: Stage[];
  byId: Map<string, Stage>;
  /** the step the agent is on now, or the last step when it has finished */
  current: string | null;
  turns: StageTurn[];
}

/** How long a thought stays on the current step. */
export const STAGE_THOUGHT_MS = 6000;
/** Items kept per step; `count` still reports them all. */
const CAP: Partial<Record<StageKind, number>> = { search: 12, read: 24, weigh: 6, act: 8, results: 12 };

/** Calls that are bookkeeping rather than work; they never open a step of their own. */
const QUIET: ReadonlySet<CallKind> = new Set<CallKind>(["meta", "question", "plan"]);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

interface Draft {
  kind: StageKind;
  /** item start times, for ordering and asides */
  times: number[];
  doneT: number | null;
  items: StageItem[];
  count: number;
  sub: string;
  /** counts used in the title, which depends on whether the step is still live */
  n: number;
}

export function buildStages(S: RunState, vt: number): StageScene {
  const turnCount = Math.max(1, S.turns);
  const users = S.chat.filter((m) => m.kind === "user");
  const turnStart = (turn: number) => users.find((m) => m.turn === turn)?.t ?? 0;
  const turnOf = (t: number) => {
    let turn = 1;
    for (const m of users) if (m.kind === "user" && m.t <= t) turn = m.turn;
    return turn;
  };

  const stages: Stage[] = [];
  const turns: StageTurn[] = [];
  let current: string | null = null;

  for (let turn = 1; turn <= turnCount; turn++) {
    const last = turn === turnCount;
    const ended = !last || S.phase === "done";
    const drafts = new Map<StageKind, Draft>();
    const draft = (kind: StageKind): Draft => {
      let d = drafts.get(kind);
      if (!d) {
        d = { kind, times: [], doneT: null, items: [], count: 0, sub: "", n: 0 };
        drafts.set(kind, d);
      }
      return d;
    };
    const end = (d: Draft, t: number | null | undefined) => {
      if (t != null) d.doneT = Math.max(d.doneT ?? 0, t);
    };

    // inputs
    for (const a of S.attachments) {
      if (a.turn !== turn) continue;
      const d = draft("inputs");
      d.times.push(a.t);
      end(d, a.t);
      d.items.push({ type: "file", id: `att:${a.id}`, name: a.name, bytes: a.bytes, kind: a.kind });
    }

    // search: count distinct results, the "sources" a search turned up
    const found = new Set<string>();
    let searches = 0;
    let searching = false;
    for (const q of S.queries) {
      if (q.turn !== turn) continue;
      const d = draft("search");
      d.times.push(q.t);
      end(d, q.doneT ?? q.t);
      searches++;
      if (q.status === "pending") searching = true;
      for (const r of q.results) found.add(r.url);
      d.items.push({ type: "query", id: q.id, label: q.label, status: q.status, results: q.results.length });
    }
    if (drafts.has("search")) {
      const d = draft("search");
      d.n = found.size;
      d.count = searches;
      d.sub = plural(searches, "search", "searches");
      if (searching) d.doneT = null;
    }

    // read
    let reading = false;
    for (const s of S.sources) {
      if (s.turn !== turn || s.t === undefined) continue;
      const d = draft("read");
      d.times.push(s.t);
      end(d, s.doneT ?? s.t);
      if (s.status === "pending") reading = true;
      d.items.push({ type: "source", id: s.id, url: s.url, domain: s.domain, title: s.title, status: s.status });
    }
    if (drafts.has("read")) {
      const d = draft("read");
      d.n = d.count = d.items.length;
      const domains = new Set(d.items.map((i) => (i.type === "source" ? i.domain : "")));
      d.sub = plural(domains.size, "site");
      if (reading) d.doneT = null;
    }

    // weigh: the claims the agent settled on, with how the sources it read lean
    for (const a of S.axes) {
      if (a.turn !== turn) continue;
      const d = draft("weigh");
      d.times.push(a.t);
      end(d, a.t);
      d.items.push({ type: "claim", id: a.id, text: a.text, tally: stanceTally(S, a.text) });
    }
    if (drafts.has("weigh")) {
      const d = draft("weigh");
      d.n = d.count = d.items.length;
      let pro = 0;
      let con = 0;
      for (const i of d.items)
        if (i.type === "claim") {
          pro += i.tally.counts.support;
          con += i.tally.counts.dispute;
        }
      d.sub = pro + con ? `${pro} for · ${con} against` : "";
    }

    // act: calls grouped by what they did, the live one first
    const groups = new Map<string, Extract<StageItem, { type: "calls" }>>();
    let working = false;
    for (const w of S.work) {
      if (w.turn !== turn || QUIET.has(w.kind)) continue;
      const d = draft("act");
      d.times.push(w.t);
      end(d, w.doneT ?? w.t);
      if (w.status === "pending") working = true;
      const key = `${w.kind}:${w.server ?? w.tool}`;
      let g = groups.get(key);
      if (!g) {
        g = { type: "calls", id: `g:${turn}:${key}`, kind: w.kind, label: w.label, count: 0, pending: 0, latest: "" };
        groups.set(key, g);
        d.items.push(g);
      }
      g.count++;
      if (w.status === "pending") g.pending++;
      g.label = w.label;
      g.latest = w.detail || w.out;
      d.count++;
    }
    if (drafts.has("act")) {
      const d = draft("act");
      d.n = d.count;
      d.items.sort((a, b) => (b.type === "calls" ? b.pending : 0) - (a.type === "calls" ? a.pending : 0));
      d.sub = plural(groups.size, "kind of work", "kinds of work");
      if (working) d.doneT = null;
    }

    // results: presented visuals, then key figures
    for (const sv of S.visuals) {
      if (sv.turn !== turn) continue;
      const d = draft("results");
      d.times.push(sv.t);
      end(d, sv.t);
      d.items.push({ type: "visual", id: sv.id, visual: sv.visual, trace: visualTrace(S, sv), rev: sv.rev });
    }
    for (const f of S.figures) {
      if (f.turn !== turn) continue;
      const d = draft("results");
      d.times.push(f.t);
      end(d, f.t);
      d.items.push({ type: "figure", id: f.id, label: f.label, value: f.value, trace: figureTrace(S, f) });
    }
    if (drafts.has("results")) {
      const d = draft("results");
      d.n = d.count = d.items.length;
    }

    // answer: the last thing the agent said in the turn
    for (const m of S.chat) {
      if (m.kind !== "answer" || turnOf(m.t) !== turn) continue;
      const d = draft("answer");
      d.times.push(m.t);
      end(d, m.t);
      // graphics first: the answer step leads with the turn's visuals and key figures, then the text
      const shown = drafts.get("results")?.items.slice(0, CAP.results) ?? [];
      d.items = [...shown, { type: "answer", id: `ans:${turn}`, text: stripMarkers(m.text) }];
      d.n = d.count = 1;
    }

    // order: inputs first, answer last, everything else by when it started
    const order = [...drafts.values()]
      .filter((d) => d.times.length)
      .sort((a, b) => rank(a) - rank(b) || Math.min(...a.times) - Math.min(...b.times));

    const ids: string[] = [];
    const built: Stage[] = order.map((d, i) => {
      const t = Math.min(...d.times);
      const next = order[i + 1];
      const later = next ? Math.min(...next.times) : null;
      const isLast = i === order.length - 1;
      const live = isLast && !ended;
      const items = d.items.slice(0, CAP[d.kind] ?? d.items.length);
      const stage: Stage = {
        id: `${turn}:${d.kind}`,
        turn,
        kind: d.kind,
        status: live ? "active" : "done",
        title: title(d.kind, d.n, live),
        sub: d.sub,
        count: d.count,
        t,
        doneT: live ? null : (later ?? d.doneT ?? t),
        items,
        aside: "",
        thought: "",
      };
      // earlier kinds of work that carried on during this step
      if (!isLast) return stage;
      const extra: string[] = [];
      for (const o of order) {
        if (o === d) continue;
        const n = o.times.filter((x) => x > t).length;
        if (n && o.kind !== "inputs" && o.kind !== "answer") extra.push(`+${asideLabel(o.kind, n)}`);
      }
      stage.aside = extra.join(" · ");
      return stage;
    });

    // a question or permission the agent is blocked on takes over as its own step
    const end0 = !last ? turnStart(turn + 1) : Number.POSITIVE_INFINITY;
    for (const c of S.controls.values()) {
      if (c.status !== "pending" || c.t < turnStart(turn) || c.t >= end0) continue;
      built.push({
        id: `${turn}:control:${c.id}`,
        turn,
        kind: "control",
        status: "waiting",
        title: CONTROL_TITLE[c.kind],
        sub: "",
        count: 1,
        t: c.t,
        doneT: null,
        items: [{ type: "control", id: c.id, control: c }],
        aside: "",
        thought: "",
      });
    }

    const top = built[built.length - 1];
    if (last && top && !ended) {
      const thought = S.thoughts[S.thoughts.length - 1];
      if (thought && thought.t >= top.t && vt - thought.t < STAGE_THOUGHT_MS) top.thought = firstLine(thought.text);
    }

    for (const s of built) {
      stages.push(s);
      ids.push(s.id);
    }
    const prompt = users.find((m) => m.turn === turn);
    turns.push({ turn, prompt: prompt?.kind === "user" ? prompt.text : S.prompt, stageIds: ids, done: ended });
    if (top) current = top.id;
  }

  return { stages, byId: new Map(stages.map((s) => [s.id, s])), current, turns };
}

const rank = (d: Draft) => (d.kind === "inputs" ? -1 : d.kind === "answer" ? 1 : 0);

const CONTROL_TITLE: Record<ControlKind, string> = {
  permission: "Needs your permission",
  question: "Has a question for you",
  plan: "Has a plan for you to review",
  elicitation: "Needs your input",
  dialog: "Needs your input",
};

function title(kind: StageKind, n: number, live: boolean): string {
  switch (kind) {
    case "inputs":
      return `${plural(n || 1, "file")} attached`;
    case "search":
      if (!n) return live ? "Searching the web" : "Searched the web";
      return `${live ? "Searching" : "Searched"} ${plural(n, "source")}`;
    case "read":
      return `${live ? "Reading" : "Read"} ${plural(n, "source")}`;
    case "weigh":
      return live ? "Weighing trade-offs" : `Weighed ${plural(n, "trade-off")}`;
    case "act":
      return `${live ? "Working through" : "Worked through"} ${plural(n, "step")}`;
    case "results":
      return n === 1 ? "1 result" : `${n} results`;
    case "answer":
      return "Answer";
    case "control":
      return "Waiting for you";
  }
}

function asideLabel(kind: StageKind, n: number): string {
  if (kind === "search") return plural(n, "search", "searches");
  if (kind === "read") return `${n} read`;
  if (kind === "weigh") return plural(n, "trade-off");
  if (kind === "act") return plural(n, "step");
  return plural(n, "result");
}

function firstLine(s: string): string {
  const line =
    s
      .split(/\n+/)
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}
