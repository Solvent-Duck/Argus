// What each agent in a repository did, as one row: what it read, each commit it made, what it has done since, and its
// pull request. The bridge reads a session's recording into a `SessionTrail`; `agentRows` lays the rows out under the
// repository's git tree. Every box opens where it is, into the reads or the steps behind it.

import type { Bounds } from "./camera.ts";
import type { AgentEvent } from "./events.ts";
import type { FleetSession } from "./fleet.ts";
import { commitOf, nextOf } from "./flow.ts";
import type { GitCommit, RepoGroup, RepoHistory } from "./repo.ts";
import type { Status, Work } from "./state.ts";
import { type TicketFlow, type TicketList, ticketFlow, ticketsBySession } from "./tickets.ts";
import { WorkspaceTimeline } from "./workspace.ts";

export interface TrailStep {
  /** the call's own id, by which its canvas finds it */
  id: string;
  kind: "source" | "search" | "step";
  label: string;
  status: Status;
}
/** A stretch of steps, with the lines its edits added and removed. */
export interface TrailWork {
  steps: TrailStep[];
  added: number;
  removed: number;
}
export interface TrailCommit extends TrailWork {
  subject: string;
  /** epoch ms */
  t: number;
}
export interface SessionTrail {
  /** searches and reads, in order */
  sources: TrailStep[];
  commits: TrailCommit[];
  /** what it did after its last commit */
  since: TrailWork;
  /** the last pull request it opened or merged; `step` is the call that did */
  pr?: { step: string; merged: boolean; url?: string; number?: number };
}

/** Reads a session's trail out of its events. Steps its sub-agents took are behind the step that started them. */
export function trailOf(events: AgentEvent[]): SessionTrail {
  const tl = new WorkspaceTimeline();
  tl.load(events);
  tl.seek(tl.total);
  const header = events.find((e) => e.type === "argus" && e.subtype === "header") as { created?: string } | undefined;
  const start = Date.parse(header?.created ?? "") || 0;
  const states = tl.agentIds().map((id) => tl.peek(id).state);
  const took = states
    .flatMap((S) => [
      ...S.queries.map((q) => ({ t: q.t, step: { id: q.toolId, kind: "search", label: q.label, status: q.status } })),
      ...S.sources
        .filter((s) => s.read && s.toolIds[0])
        .map((s) => ({
          t: s.t ?? 0,
          step: { id: s.toolIds[0] ?? "", kind: "source", label: s.title || s.url, status: s.status },
        })),
    ])
    .sort((a, b) => a.t - b.t);
  const fresh = (): TrailWork => ({ steps: [], added: 0, removed: 0 });
  const trail: SessionTrail = { sources: took.map((x) => x.step as TrailStep), commits: [], since: fresh() };
  const work: Work[] = states.flatMap((S) => S.work.filter((w) => w.scope === "main")).sort((a, b) => a.t - b.t);
  for (const w of work) {
    const at = trail.since;
    at.steps.push({ id: w.toolId, kind: "step", label: w.label, status: w.status });
    if (w.extra?.type === "diff" && w.status === "done") {
      at.added += w.extra.added;
      at.removed += w.extra.removed;
    }
    const subject = commitOf(w);
    if (subject) {
      trail.commits.push({ ...at, subject, t: start + (w.doneT ?? w.t) });
      trail.since = fresh();
    }
    for (const n of nextOf(w)) {
      if (n.kind !== "pr") continue;
      const merged = n.label.startsWith("Merged");
      const url = n.refs.find((r) => /\/pull\/\d+$/.test(r)) ?? (merged ? trail.pr?.url : undefined);
      const number = Number(/\/pull\/(\d+)$/.exec(url ?? "")?.[1] ?? /\d+$/.exec(n.label)?.[0]) || undefined;
      trail.pr = { step: w.toolId, merged, ...(url ? { url } : {}), ...(number ? { number } : {}) };
    }
  }
  return trail;
}

// ---------- the rows ----------

export interface RowItem extends TrailStep {
  x: number;
  y: number;
  w: number;
}
export interface RowBox {
  id: string;
  kind: "sources" | "earlier" | "commit" | "since" | "pr";
  x: number;
  y: number;
  w: number;
  label: string;
  detail: string;
  /** what it opens in place, and whether it is open */
  toggle?: string;
  open?: boolean;
  /** the commit in the repository's history, where it is there */
  commit?: GitCommit;
  /** when it was made, epoch ms */
  t?: number;
  /** a pull request's page, and the call that opened or merged it */
  url?: string;
  step?: string;
  items: RowItem[];
}
export interface AgentRow {
  f: FleetSession;
  x: number;
  y: number;
  w: number;
  /** still being read */
  loading: boolean;
  /** the ticket it is on */
  ticket?: string;
  boxes: RowBox[];
}
export interface AgentRows {
  rows: AgentRow[];
  tickets?: TicketFlow & { x: number; y: number };
  /** agents left out, and the key that brings them in */
  more: number;
  toggle: string;
  moreAt: { x: number; y: number };
  bounds: Bounds;
}

/** Sizes of the rows. `note` is the line over a commit: its hash and when. */
export const ROW = {
  box: 164,
  h: 50,
  gap: 26,
  head: 50,
  note: 20,
  item: 26,
  read: 230,
  step: 260,
  min: 380,
  gapX: 56,
  gapY: 34,
} as const;
/** As wide as two columns may be: any wider, and the first agents are off a screen you can still read. */
const READABLE = 1700;
/** Agents shown before "more", and commits before they fold. */
const AGENTS = 8;
const COMMITS = 3;
/** Reads are listed in a second column from here on. */
const SPLIT = 8;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const agentsKey = (g: RepoGroup) => `agents:${g.key}`;

/** The agents whose rows show, the ones that need someone first. */
export const agentsShown = (g: RepoGroup, open: ReadonlySet<string>): FleetSession[] =>
  open.has(agentsKey(g)) ? g.sessions : g.sessions.slice(0, AGENTS);

const workDetail = (w: TrailWork): string => {
  const failed = w.steps.filter((s) => s.status === "failed").length;
  return [
    plural(w.steps.length, "step"),
    w.added || w.removed ? `+${w.added} −${w.removed}` : "",
    failed ? `${failed} failed` : "",
  ]
    .filter(Boolean)
    .join(" · ");
};

/** One row with its corner at the origin. */
function rowOf(
  f: FleetSession,
  trail: SessionTrail | undefined,
  history: RepoHistory | null,
  open: ReadonlySet<string>,
): { boxes: RowBox[]; w: number; h: number } {
  const boxes: RowBox[] = [];
  const y = ROW.head + ROW.note;
  let x = 0;
  let h: number = y + ROW.h;
  const add = (
    b: Omit<RowBox, "x" | "y" | "w" | "items" | "open">,
    steps: readonly TrailStep[] = [],
    split = false,
  ) => {
    const isOpen = !!b.toggle && open.has(b.toggle);
    const cols = split && steps.length > SPLIT ? 2 : 1;
    const per = Math.ceil(steps.length / cols);
    const w = split ? ROW.read : ROW.step;
    const items = isOpen
      ? steps.map((s, i) => ({
          ...s,
          x: x + Math.floor(i / per) * w,
          y: y + ROW.h + 6 + (i % per) * ROW.item,
          w: w - 12,
        }))
      : [];
    boxes.push({ ...b, x, y, w: ROW.box, items, ...(b.toggle ? { open: isOpen } : {}) });
    if (items.length) h = Math.max(h, y + ROW.h + 6 + per * ROW.item);
    x += Math.max(ROW.box, items.length ? cols * w - 12 : 0) + ROW.gap;
  };
  if (trail) {
    const id = f.session.id;
    if (trail.sources.length) {
      const reads = trail.sources.filter((s) => s.kind === "source").length;
      const searches = trail.sources.length - reads;
      const detail = [reads && `${reads} read`, searches && plural(searches, "search", "searches")].filter(Boolean);
      const key = `row:${id}:sources`;
      add({ id: key, kind: "sources", toggle: key, label: "Sources", detail: detail.join(" · ") }, trail.sources, true);
    }
    const all = `row:${id}:commits`;
    const early = trail.commits.length - COMMITS;
    // one alone takes no more room than the box that would stand for it
    if (early > 1)
      add({
        id: all,
        kind: "earlier",
        toggle: all,
        label: open.has(all) ? "Fewer commits" : `${early} earlier commits`,
        detail: open.has(all)
          ? ""
          : plural(
              trail.commits.slice(0, early).reduce((n, c) => n + c.steps.length, 0),
              "step",
            ),
      });
    trail.commits.forEach((c, i) => {
      if (early > 1 && i < early && !open.has(all)) return;
      const commit = history?.commits.find((x) => x.subject === c.subject);
      const key = `row:${id}:commit:${i}`;
      add(
        {
          id: key,
          kind: "commit",
          toggle: key,
          label: c.subject,
          detail: workDetail(c),
          t: commit?.t ?? c.t,
          ...(commit ? { commit } : {}),
        },
        c.steps,
      );
    });
    if (trail.since.steps.length) {
      const key = `row:${id}:since`;
      const label = trail.commits.length ? "Since then" : "No commit yet";
      add({ id: key, kind: "since", toggle: key, label, detail: workDetail(trail.since) }, trail.since.steps);
    }
    const pr = pullOf(f, trail, history);
    if (pr) add({ id: `row:${id}:pr`, kind: "pr", ...pr });
  }
  return { boxes, w: Math.max(ROW.min, x - ROW.gap), h };
}

/** Its own pull request, or the one that brought the branch it committed to into the trunk. */
function pullOf(f: FleetSession, { pr, commits }: SessionTrail, history: RepoHistory | null) {
  const { branch } = f.session;
  const merge = history?.commits.find((c) => {
    const m = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/.exec(c.subject);
    return !!m && (pr?.number ? Number(m[1]) === pr.number : !pr && commits.length > 0 && m[2] === branch);
  });
  if (!pr && !merge) return null;
  const number = pr?.number ?? /#(\d+)/.exec(merge?.subject ?? "")?.[1];
  return {
    label: number ? `Pull request ${number}` : "Pull request",
    detail: merge || pr?.merged ? "Merged" : "Open when last seen",
    ...(merge ? { commit: merge } : {}),
    ...(pr ? { step: pr.step } : {}),
    ...(pr?.url ? { url: pr.url } : {}),
  };
}

/**
 * The rows and the tickets, below a tree of the given size: in two columns where both can be read at once and that draws
 * the whole larger in a viewport of shape `aspect`, else in one; and at the tree's right, where its sessions are. The
 * tickets are one more cell: the first of two columns, or under the agents in one. Opening a box moves only what comes
 * after it in its row, below it, and beside it.
 */
export function agentRows(
  g: RepoGroup,
  trails: ReadonlyMap<string, SessionTrail>,
  history: RepoHistory | null,
  o: { open: ReadonlySet<string>; tree: { w: number; h: number }; aspect: number; tickets?: TicketList | undefined },
): AgentRows {
  const shown = agentsShown(g, o.open);
  type Cell = { w: number; h: number; f?: FleetSession; boxes: RowBox[]; flow?: TicketFlow };
  const measure = (open: ReadonlySet<string>, n: number): Cell[] => {
    const rows = shown.map((f): Cell => ({ f, ...rowOf(f, trails.get(f.session.id), history, open) }));
    if (!o.tickets?.tickets.length) return rows;
    const flow = ticketFlow(o.tickets, g.sessions, { open, key: g.key });
    const cell: Cell = { w: flow.w, h: flow.h, boxes: [], flow };
    return n > 1 ? [cell, ...rows] : [...rows, cell];
  };
  /** Which column each goes in: the shortest so far, so that a tall one leaves no hole beside it. */
  const share = (list: readonly Cell[], n: number): number[] => {
    const tall = Array.from({ length: n }, () => 0);
    return list.map((r) => {
      const c = tall.indexOf(Math.min(...tall));
      tall[c] = (tall[c] ?? 0) + r.h + ROW.gapY;
      return c;
    });
  };
  const size = (list: readonly Cell[], cols: readonly number[], n: number) => {
    const each = Array.from({ length: n }, (_, c) => list.filter((_, i) => cols[i] === c));
    const w = each.map((col) => Math.max(0, ...col.map((r) => r.w)));
    return {
      w,
      wide: w.reduce((sum, v) => sum + v + ROW.gapX, -ROW.gapX),
      tall: Math.max(0, ...each.map((col) => col.reduce((sum, r) => sum + r.h + ROW.gapY, -ROW.gapY))),
    };
  };
  // columns and place are decided with everything closed, so that opening something never moves it
  const none: ReadonlySet<string> = new Set();
  const closed = (n: number) => {
    const list = measure(none, n);
    const cols = share(list, n);
    return { cols, ...size(list, cols, n) };
  };
  const [one, two] = [closed(1), closed(2)];
  const scale = ({ wide, tall }: typeof one) => Math.min(o.aspect / Math.max(o.tree.w, wide), 1 / (o.tree.h + tall));
  const cells = shown.length + (o.tickets?.tickets.length ? 1 : 0);
  const n = cells > 1 && o.aspect >= 1 && two.wide <= READABLE && scale(two) >= scale(one) ? 2 : 1;
  const { cols, wide: was } = n > 1 ? two : one;
  const x0 = Math.max(0, o.tree.w - was);
  const y0 = o.tree.h + ROW.gapY;
  const list = measure(o.open, n);
  const { w, wide, tall } = size(list, cols, n);
  const next = w.map(() => y0);
  const on = o.tickets ? ticketsBySession(o.tickets, g.sessions) : undefined;
  const rows: AgentRow[] = [];
  let tickets: AgentRows["tickets"];
  list.forEach((c, i) => {
    const col = cols[i] ?? 0;
    const x = x0 + (col ? (w[0] ?? 0) + ROW.gapX : 0);
    const y = next[col] ?? y0;
    next[col] = y + c.h + ROW.gapY;
    if (c.flow) tickets = { ...c.flow, x, y };
    if (!c.f) return;
    const { id } = c.f.session;
    const ticket = on?.get(id);
    rows.push({ f: c.f, x, y, w: c.w, loading: !trails.has(id), boxes: c.boxes, ...(ticket ? { ticket } : {}) });
  });
  const bottom = y0 + tall;
  const more = g.sessions.length - shown.length;
  return {
    rows,
    ...(tickets ? { tickets } : {}),
    more,
    toggle: agentsKey(g),
    moreAt: { x: x0, y: bottom + 14 },
    bounds: { x0: 0, y0: 0, x1: Math.max(o.tree.w, x0 + wide), y1: bottom + (more ? 44 : 0) },
  };
}
