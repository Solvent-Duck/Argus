// The fleet: every session at once, whoever started it. Sessions are grouped by repository and branch, or by the
// task they work on, and a session that another one started hangs under it, so a swarm reads as a tree. Built from
// session summaries rather than run states, so seventy live sessions cost seventy small objects; a session's
// events load only when it is opened.

import type { Bounds } from "./camera.ts";
import type { SessionSummary } from "./events.ts";

/** `input`: blocked on someone. `active`: working. `idle`: its turn ended, or it went quiet. */
export type FleetAttention = "input" | "active" | "idle";
/** What the top level of the fleet is: repositories (then branches), or tasks (then repository and branch). */
export type FleetGrouping = "repo" | "task";

export interface FleetSession {
  session: SessionSummary;
  attention: FleetAttention;
  /** the sessions it started (`parent` names it), most urgent first */
  children: FleetSession[];
}
export interface FleetSubgroup {
  key: string;
  /** a branch, or under a task the repository and branch; empty when there is none to name */
  name: string;
  /** the sessions nobody in the fleet started; the rest hang under these */
  roots: FleetSession[];
  /** how many sessions it holds, children included */
  count: number;
}
export interface FleetGroup {
  key: string;
  name: string;
  /** a repository's `owner/name`, or its folder when it has no remote */
  detail?: string;
  subgroups: FleetSubgroup[];
}
export interface Fleet {
  grouping: FleetGrouping;
  groups: FleetGroup[];
  total: number;
  input: number;
  active: number;
  /** whether any session names a task, so grouping by task has something to show */
  tasks: boolean;
}

/** A session that says it is working but has reported nothing for this long has probably died: show it idle. */
export const FLEET_STALE_MS = 10 * 60_000;
/** Finished sessions stay on the fleet this long; older ones are in the session list. */
export const FLEET_RECENT_MS = 12 * 3_600_000;

const RANK: Record<FleetAttention, number> = { input: 0, active: 1, idle: 2 };

export function fleetAttention(s: SessionSummary, now: number): FleetAttention {
  if (s.status === "requires_action") return "input";
  if ((s.status === "running" || s.status === "starting") && now - s.updated < FLEET_STALE_MS) return "active";
  return "idle";
}

export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * `owner/name` from the address of a git remote, in any of its forms (`https://host/owner/name.git`,
 * `git@host:owner/name`, `ssh://…`): what a repository is called on every machine that has it. Empty for a remote
 * that is a folder, which names nothing elsewhere. Anything before the host, a credential included, is dropped.
 */
export function repositoryOf(remote: string): string {
  const url = remote.trim();
  if (!url || /^(\/|\.|~|file:|[A-Za-z]:\\)/.test(url)) return "";
  const parts = url
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split(/[/:]/)
    .filter(Boolean);
  const name = parts.slice(-2).join("/");
  return parts.length >= 3 && REPOSITORY.test(name) ? name : "";
}
/** What a repository's `owner/name` may be made of: it is shown, and used as a key. */
export const REPOSITORY = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
/** One repository on several machines has several paths and one remote: the remote names it, where there is one. */
export const repoKey = (s: SessionSummary): string => s.repository?.toLowerCase() || s.repo || "";
const size = (f: FleetSession): number => 1 + f.children.reduce((n, c) => n + size(c), 0);
/** A tree is as urgent as the most urgent session in it, so a child that needs someone lifts its whole swarm. */
const rank = (f: FleetSession): number => Math.min(RANK[f.attention], ...f.children.map(rank));
const latest = (f: FleetSession): number => Math.max(f.session.updated, ...f.children.map(latest));
const urgent = (a: FleetSession, b: FleetSession) => rank(a) - rank(b) || latest(b) - latest(a);
const lead = <T>(list: T[]) => list[0] as T;

/**
 * Groups the sessions worth watching now: every one that is working or waiting, and those that finished lately.
 * A session started by another in the fleet sits under it, wherever it runs itself.
 */
export function buildFleet(list: readonly SessionSummary[], now: number, grouping: FleetGrouping = "repo"): Fleet {
  const shown: FleetSession[] = list
    .map((session) => ({ session, attention: fleetAttention(session, now), children: [] }))
    // a finished session that never took a turn (opened and closed, or failed to start) has nothing to show
    .filter((f) => f.attention !== "idle" || (f.session.turns > 0 && now - f.session.updated < FLEET_RECENT_MS));

  // hang each session under the one that started it
  const byId = new Map(shown.map((f) => [f.session.id, f]));
  const roots: FleetSession[] = [];
  for (const f of shown) {
    const parent = f.session.parent ? byId.get(f.session.parent) : undefined;
    // a session cannot hang under itself or under one of its own descendants
    let up = parent;
    while (up && up !== f) up = up.session.parent ? byId.get(up.session.parent) : undefined;
    if (parent && !up) parent.children.push(f);
    else roots.push(f);
  }
  for (const f of shown) f.children.sort(urgent);

  const groups = new Map<
    string,
    { name: string; detail?: string; subs: Map<string, { name: string; roots: FleetSession[] }> }
  >();
  for (const f of roots) {
    const s = f.session;
    const repo = repoKey(s);
    const shown = s.repository || s.repo || "";
    const where = shown ? folderName(shown) : "";
    const [key, name, detail, subKey, subName] =
      grouping === "task"
        ? [
            s.task ?? "",
            s.task || "No task",
            undefined,
            `${repo}\n${s.branch ?? ""}`,
            [where, s.branch].filter(Boolean).join(" · "),
          ]
        : [repo, where || "No repository", shown || undefined, s.branch ?? "", s.branch ?? ""];
    let g = groups.get(key);
    if (!g) {
      g = { name, ...(detail ? { detail } : {}), subs: new Map() };
      groups.set(key, g);
    }
    const sub = g.subs.get(subKey);
    if (sub) sub.roots.push(f);
    else g.subs.set(subKey, { name: subName, roots: [f] });
  }

  const out: FleetGroup[] = [...groups].map(([key, g]) => ({
    key,
    name: g.name,
    ...(g.detail ? { detail: g.detail } : {}),
    subgroups: [...g.subs]
      .map(([subKey, sub]) => ({
        key: subKey,
        name: sub.name,
        roots: sub.roots.sort(urgent),
        count: sub.roots.reduce((n, r) => n + size(r), 0),
      }))
      .sort((a, b) => urgent(lead(a.roots), lead(b.roots))),
  }));
  // the group with the most urgent session first, then the most recent
  out.sort((a, b) => urgent(lead(lead(a.subgroups).roots), lead(lead(b.subgroups).roots)));

  return {
    grouping,
    groups: out,
    total: shown.length,
    input: shown.filter((f) => f.attention === "input").length,
    active: shown.filter((f) => f.attention === "active").length,
    tasks: shown.some((f) => !!f.session.task),
  };
}

// ---------- the fleet on a canvas ----------

export interface FleetFrame {
  key: string;
  /** 0: a group (repository or task). 1: a subgroup inside it. */
  level: 0 | 1;
  name: string;
  detail?: string;
  count: number;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface FleetTile {
  id: string;
  item: FleetSession;
  /** the name of the subgroup it sits in, so a tile can say when its own branch differs */
  within: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface FleetEdge {
  id: string;
  /** an SVG path from the session that started the other down to it */
  d: string;
  from: string;
  to: string;
}
export interface FleetScene {
  frames: FleetFrame[];
  tiles: FleetTile[];
  edges: FleetEdge[];
  bounds: Bounds;
  /** the area holding every session that is working or waiting; the whole fleet when none is */
  focus: Bounds;
}

/** Sizes of the canvas layout: a tile, the gaps between tiles and between trees, and the padding of frames. */
export const FLEET = {
  tile: { w: 250, h: 104 },
  gap: { x: 20, y: 52 },
  tree: 36,
  /** how many of the sessions one session started sit side by side before the next row */
  fan: 4,
  sub: { pad: 18, head: 34, gap: 22 },
  group: { pad: 24, head: 58, gap: 64 },
  /** a subgroup wraps its trees past this width */
  rowWidth: 1500,
} as const;

interface Placed {
  tiles: FleetTile[];
  edges: FleetEdge[];
  w: number;
  h: number;
}

/**
 * A tree: a session centred over the sessions it started. Each child's own subtree sits below it; a session that
 * started many has them in rows of `FLEET.fan`, so a big swarm grows down as well as across.
 */
function placeTree(root: FleetSession, within: string): Placed {
  const { tile, gap, fan } = FLEET;
  const kids = root.children.map((c) => placeTree(c, within));
  // the children in rows, each row as wide as its subtrees
  const lines: Placed[][] = [];
  for (let i = 0; i < kids.length; i += fan) lines.push(kids.slice(i, i + fan));
  const lineW = (line: Placed[]) => line.reduce((n, k) => n + k.w, 0) + gap.x * Math.max(0, line.length - 1);
  const w = Math.max(tile.w, ...lines.map(lineW));
  const me: FleetTile = { id: root.session.id, item: root, within, x: (w - tile.w) / 2, y: 0, w: tile.w, h: tile.h };
  const tiles = [me];
  const edges: FleetEdge[] = [];
  let y: number = tile.h + gap.y;
  for (const line of lines) {
    let x = (w - lineW(line)) / 2;
    for (const k of line) {
      for (const t of k.tiles) tiles.push({ ...t, x: t.x + x, y: t.y + y });
      for (const e of k.edges) edges.push({ ...e, d: movePath(e.d, x, y) });
      const child = k.tiles[0] as FleetTile;
      const x1 = me.x + tile.w / 2;
      const x2 = child.x + x + tile.w / 2;
      const y1 = tile.h;
      edges.push({
        id: `${me.id}>${child.id}`,
        from: me.id,
        to: child.id,
        // relative to this tree; moved with it by `shift`
        d: `M${x1},${y1} C${x1},${y1 + gap.y / 2} ${x2},${y - gap.y / 2} ${x2},${y}`,
      });
      x += k.w + gap.x;
    }
    y += Math.max(...line.map((k) => k.h)) + gap.y;
  }
  return { tiles, edges, w, h: lines.length ? y - gap.y : tile.h };
}

const movePath = (d: string, dx: number, dy: number): string =>
  d.replace(/(-?[\d.]+),(-?[\d.]+)/g, (_, x, y) => `${+x + dx},${+y + dy}`);
function shift(p: Placed, dx: number, dy: number): Placed {
  return {
    ...p,
    tiles: p.tiles.map((t) => ({ ...t, x: t.x + dx, y: t.y + dy })),
    edges: p.edges.map((e) => ({ ...e, d: movePath(e.d, dx, dy) })),
  };
}

/** The area some rectangles take up together; empty at the origin when there are none. */
export const cover = (list: readonly { x: number; y: number; w: number; h: number }[]): Bounds =>
  list.length
    ? {
        x0: Math.min(...list.map((r) => r.x)),
        y0: Math.min(...list.map((r) => r.y)),
        x1: Math.max(...list.map((r) => r.x + r.w)),
        y1: Math.max(...list.map((r) => r.y + r.h)),
      }
    : { x0: 0, y0: 0, x1: 0, y1: 0 };

/**
 * Where to put boxes of different sizes so that the whole is drawn largest in a viewport of shape `aspect`: in however
 * many columns that takes, each box in the column that is shortest so far. Boxes differ a lot in height, and rows
 * would leave the space under the short ones empty.
 */
export function packColumns(
  boxes: readonly { w: number; h: number }[],
  gap: number,
  aspect: number,
): { x: number; y: number }[] {
  const columns = (n: number) => {
    const cols = Array.from({ length: n }, () => ({ w: 0, h: 0 }));
    const put = boxes.map((g) => {
      const c = cols.reduce((low, col, i) => (col.h < (cols[low]?.h ?? 0) ? i : low), 0);
      const col = cols[c] as { w: number; h: number };
      const y = col.h;
      col.w = Math.max(col.w, g.w);
      col.h += g.h + gap;
      return { c, y };
    });
    const x = cols.map((_, i) => cols.slice(0, i).reduce((sum, col) => sum + col.w + gap, 0));
    const w = cols.reduce((sum, col) => sum + col.w + gap, -gap);
    const h = Math.max(...cols.map((col) => col.h)) - gap;
    return {
      at: put.map((p) => ({ x: x[p.c] ?? 0, y: p.y })),
      // how large the whole would be drawn once framed in a viewport of that shape: bigger reads better
      scale: Math.min(Math.max(0.1, aspect) / Math.max(1, w), 1 / Math.max(1, h)),
    };
  };
  let best = columns(1);
  for (let n = 2; n <= boxes.length; n++) {
    const next = columns(n);
    if (next.scale > best.scale) best = next;
  }
  return best.at;
}

/**
 * Lays the fleet out as frames within frames: each group holds its subgroups, each subgroup its trees in rows, and
 * the groups sit in rows of their own. `aspect` is the shape to fill (width over height, the viewport's): the
 * groups go as many to a row as lets the whole fleet be drawn largest in that shape, on a wide screen or a tall one.
 */
export function fleetScene(fleet: Fleet, aspect = 1.6): FleetScene {
  const { sub, group, tree, rowWidth } = FLEET;

  // each group on its own, from its top-left corner
  const laid = fleet.groups.map((g) => {
    const frames: FleetFrame[] = [];
    const tiles: FleetTile[] = [];
    const edges: FleetEdge[] = [];
    // subgroups stacked inside the group, each wrapping its trees into rows
    const blocks = g.subgroups.map((s) => {
      const placed: Placed[] = [];
      let x = 0;
      let y = 0;
      let lineH = 0;
      let w = 0;
      for (const root of s.roots) {
        const t = placeTree(root, s.name);
        if (x > 0 && x + t.w > rowWidth) {
          x = 0;
          y += lineH + tree;
          lineH = 0;
        }
        placed.push(shift(t, x, y));
        x += t.w + tree;
        lineH = Math.max(lineH, t.h);
        w = Math.max(w, x - tree);
      }
      return { s, placed, w: w + 2 * sub.pad, h: y + lineH + sub.head + 2 * sub.pad };
    });
    const w = Math.max(...blocks.map((b) => b.w), 280) + 2 * group.pad;
    const h =
      blocks.reduce((n, b) => n + b.h, 0) + sub.gap * Math.max(0, blocks.length - 1) + group.head + 2 * group.pad;
    frames.push({
      key: g.key,
      level: 0,
      name: g.name,
      ...(g.detail ? { detail: g.detail } : {}),
      count: g.subgroups.reduce((n, s) => n + s.count, 0),
      x: 0,
      y: 0,
      w,
      h,
    });
    let sy = group.head + group.pad;
    for (const b of blocks) {
      frames.push({
        key: `${g.key}\n${b.s.key}`,
        level: 1,
        name: b.s.name,
        count: b.s.count,
        x: group.pad,
        y: sy,
        w: w - 2 * group.pad,
        h: b.h,
      });
      for (const p of b.placed) {
        const moved = shift(p, group.pad + sub.pad, sy + sub.head + sub.pad);
        tiles.push(...moved.tiles);
        edges.push(...moved.edges);
      }
      sy += b.h + sub.gap;
    }
    return { frames, tiles, edges, w, h };
  });

  const at = packColumns(laid, group.gap, aspect);
  const frames: FleetFrame[] = [];
  const tiles: FleetTile[] = [];
  const edges: FleetEdge[] = [];
  laid.forEach((g, i) => {
    const { x, y } = at[i] as { x: number; y: number };
    for (const f of g.frames) frames.push({ ...f, x: f.x + x, y: f.y + y });
    const moved = shift({ tiles: g.tiles, edges: g.edges, w: g.w, h: g.h }, x, y);
    tiles.push(...moved.tiles);
    edges.push(...moved.edges);
  });

  const bounds = cover(frames);
  const busy = tiles.filter((t) => t.item.attention !== "idle");
  return { frames, tiles, edges, bounds, focus: busy.length ? cover(busy) : bounds };
}

/** "5m ago" */
export function timeAgo(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** The sessions that wait for someone, the one that has waited longest first. */
export const whoWaits = (sessions: readonly FleetSession[]): FleetSession[] =>
  sessions
    .filter((f) => f.attention === "input")
    .sort((a, b) => a.session.updated - b.session.updated || a.session.id.localeCompare(b.session.id));

/** What the session is doing, in a line. */
export function statusLine(f: FleetSession, now: number): string {
  const s = f.session;
  if (f.attention === "input") return s.asks || "Waiting for someone";
  if (f.attention === "active") return s.verb || "Working";
  if (s.status === "running") return `Quiet since ${timeAgo(s.updated, now)}`;
  return `${s.status === "closed" || !s.status ? "Ended" : "Finished its turn"} ${timeAgo(s.updated, now)}`;
}
