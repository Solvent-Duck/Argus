// Every repository as its git tree, left to right, with the sessions at the end of the branches they work on: what the
// fleet opens on. The trunk runs along the top; a branch leaves it at the commit it forked from and either comes back
// where it was merged or runs on to its sessions. History comes from the bridge (`RepoHistory`); without one (another
// machine's repository, a folder that is gone) the branches are drawn from the sessions alone.

import type { Bounds } from "./camera.ts";
import {
  cover,
  type Fleet,
  type FleetAttention,
  type FleetSession,
  folderName,
  packColumns,
  repoKey,
} from "./fleet.ts";

export interface GitCommit {
  sha: string;
  parents: string[];
  /** when it was committed, epoch ms */
  t: number;
  author: string;
  subject: string;
}
export interface GitCommitDetail extends GitCommit {
  body: string;
  /** each file's hunks as diff lines; `more` were left out */
  files: { file: string; added: number; removed: number; lines: string[]; more?: number }[];
  moreFiles?: number;
}
export interface RepoHistory {
  /** the repository's folder on this machine */
  repo: string;
  trunk: string;
  /** the trunk's newest commit */
  tip: string;
  /** every other branch, newest first */
  branches: { name: string; sha: string; t: number }[];
  /** the newest commits these reach, newest first */
  commits: GitCommit[];
}

export interface RepoGroup {
  key: string;
  name: string;
  /** a repository's `owner/name`, or its folder when it has no remote */
  detail: string;
  /** its folder on this machine, to read its history from */
  path?: string;
  /** every session in it, the ones that need someone first */
  sessions: FleetSession[];
}

/** `input`, `active`, `idle`: as its most urgent session. `quiet`: a branch nobody is on. `merged`: back in the trunk. */
export type LineTone = FleetAttention | "quiet" | "merged";
export interface TreeDot {
  id: string;
  line: string;
  tone: LineTone;
  x: number;
  y: number;
  label: string;
  /** a commit; without one it stands for commits folded away, and `toggle` opens or closes them */
  commit?: GitCommit;
  toggle?: string;
}
export interface TreeLine {
  id: string;
  /** the branch it is; empty for sessions on none */
  branch: string;
  /** the branch it left */
  from?: string;
  tone: LineTone;
  d: string;
  /** from where the branch was merged to the sessions still on it */
  rest?: string;
}
/** The end of a branch: its name and the sessions on it. */
export interface TreeHead {
  line: string;
  branch: string;
  tone: LineTone;
  x: number;
  y: number;
  h: number;
  sessions: FleetSession[];
  /** sessions not shown, and the key that shows them */
  more: number;
  toggle: string;
  /** when a branch nobody is on last changed */
  t?: number;
}
export interface RepoTree {
  key: string;
  name: string;
  detail: string;
  lines: TreeLine[];
  dots: TreeDot[];
  heads: TreeHead[];
  /** a merged branch's name, under where it starts */
  names: { line: string; branch: string; x: number; y: number }[];
  /** branches left out, and the key that brings them in */
  hidden: number;
  toggle: string;
  /** between commits: how long a title can be */
  step: number;
  w: number;
  h: number;
}
export interface RepoScene {
  repos: (RepoTree & { x: number; y: number })[];
  bounds: Bounds;
  /** the heads of every branch that is working or waiting; everything when none is */
  focus: Bounds;
}

/** Sizes of the tree: a column between commits, the text at a branch's end, and a repository's padding. */
export const TREE = {
  col: 150,
  /** the same among other repositories, where there is less room for titles */
  near: 112,
  /** from the last commit to the heads */
  reach: 90,
  head: 330,
  name: 24,
  session: 42,
  more: 26,
  row: 62,
  /** a line's own y inside its row, below the commit titles above it */
  rise: 30,
  pad: 26,
  title: 52,
  gap: 28,
} as const;

/** How much a repository shows among the others, and on its own. The rest is folded, never dropped without saying. */
const FEW = { commits: 2, trunk: 1, merged: 2, quiet: 3, sessions: 3 };
const MANY = { commits: 8, trunk: 6, merged: 8, quiet: 40, sessions: 6 };
/** A branch nobody is on is worth showing among the others for this long after its last commit. */
const QUIET_MS = 14 * 86_400_000;

const RANK: Record<FleetAttention, number> = { input: 0, active: 1, idle: 2 };
const urgent = (a: FleetSession, b: FleetSession) =>
  RANK[a.attention] - RANK[b.attention] || b.session.updated - a.session.updated;

/** The fleet's sessions by repository, whoever started them: the repository that needs someone most comes first. */
export function repoGroups(fleet: Fleet): RepoGroup[] {
  const all: FleetSession[] = [];
  const walk = (list: readonly FleetSession[]) => {
    for (const f of list) {
      all.push(f);
      walk(f.children);
    }
  };
  for (const g of fleet.groups) for (const s of g.subgroups) walk(s.roots);
  const out = new Map<string, RepoGroup>();
  for (const f of all.sort(urgent)) {
    const s = f.session;
    const key = repoKey(s);
    let g = out.get(key);
    if (!g) {
      const shown = s.repository || s.repo || "";
      g = { key, name: shown ? folderName(shown) : "No repository", detail: shown, sessions: [] };
      out.set(key, g);
    }
    if (!g.path && s.repo && !s.host) g.path = s.repo;
    g.sessions.push(f);
  }
  return [...out.values()];
}

/** A branch as it is laid out: its own commits oldest first, and where it left another line. */
interface Line {
  id: string;
  branch: string;
  own: GitCommit[];
  from?: { line: Line; sha: string };
  /** the trunk commit that merged it */
  merge?: GitCommit;
  sessions: FleetSession[];
  t?: number;
  tone: LineTone;
}
interface Item {
  id: string;
  line: Line;
  label: string;
  commit?: GitCommit;
  toggle?: string;
  after: string[];
}

/** The branch a merge commit names, when the branch itself has been deleted. */
const mergedName = (subject: string): string =>
  /^Merge pull request \S+ from [^/\s]+\/(\S+)/.exec(subject)?.[1] ??
  /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(subject)?.[1]?.replace(/^origin\//, "") ??
  "";

export interface RepoTreeOptions {
  now: number;
  /** what was unfolded, by key */
  open?: ReadonlySet<string>;
  /** the repository is shown on its own */
  alone?: boolean;
  /** commits to draw however far back they are */
  show?: Iterable<string>;
}

export function repoTree(group: RepoGroup, history: RepoHistory | null, o: RepoTreeOptions): RepoTree {
  const cap = o.alone ? MANY : FEW;
  const isOpen = (key: string) => !!o.open?.has(key);
  const bySha = new Map(history?.commits.map((c) => [c.sha, c]));
  const branches = new Map(history?.branches.map((b) => [b.name, b]));
  const here = new Map<string, FleetSession[]>();
  for (const f of group.sessions) {
    const b = f.session.branch ?? "";
    const on = here.get(b);
    if (on) on.push(f);
    else here.set(b, [f]);
  }
  const line = (branch: string, more: Partial<Line> = {}): Line => {
    const sessions = here.get(branch) ?? [];
    return {
      id: `${group.key}\n${branch}`,
      branch,
      own: [],
      sessions,
      tone: sessions[0]?.attention ?? "quiet",
      ...more,
    };
  };

  // ---------- which lines there are, and which commits are whose ----------

  const owner = new Map<string, Line>();
  /** The commits from a tip back to one another line has, oldest first. */
  const claim = (l: Line, tip: string) => {
    let at: string | undefined = tip;
    while (at && !owner.has(at)) {
      const c = bySha.get(at);
      if (!c) break;
      owner.set(at, l);
      l.own.unshift(c);
      at = c.parents[0];
    }
    const from = at ? owner.get(at) : undefined;
    if (at && from && from !== l) l.from = { line: from, sha: at };
  };

  const lines: Line[] = [];
  const hiddenKey = `branches:${group.key}`;
  let hidden = 0;
  if (history) {
    const trunk = line(history.trunk);
    claim(trunk, history.tip);
    lines.push(trunk);
    // everything the trunk already has
    const inTrunk = new Set<string>();
    const todo = [history.tip];
    for (let sha = todo.pop(); sha; sha = todo.pop()) {
      if (inTrunk.has(sha)) continue;
      inTrunk.add(sha);
      todo.push(...(bySha.get(sha)?.parents ?? []));
    }
    const picked = new Map<string, { tip: string; line: Line }>();
    const pick = (name: string, tip: string, more: Partial<Line> = {}) => {
      if (!picked.has(name)) picked.set(name, { tip, line: line(name, more) });
    };
    // the merges the trunk took lately, and those that brought in a branch someone is still on
    const refs = new Map([...branches.values()].map((b) => [b.sha, b.name]));
    const merges = trunk.own.filter((c) => c.parents.length > 1).reverse();
    merges.forEach((m, i) => {
      const tip = m.parents[1] ?? "";
      const name = refs.get(tip) || mergedName(m.subject);
      const busy = here.has(name) && (branches.get(name)?.sha ?? tip) === tip;
      if (name && name !== history.trunk && (busy || i < cap.merged))
        pick(name, tip, { merge: m, ...(busy ? {} : { sessions: [], tone: "merged" }) });
    });
    for (const [name] of here) {
      const b = branches.get(name);
      // a branch that has moved on since it was merged is its own line again
      if (b && picked.get(name)?.tip !== b.sha) {
        picked.delete(name);
        pick(name, b.sha, { t: b.t });
      }
    }
    const quiet = [...branches.values()].filter((b) => !picked.has(b.name) && !inTrunk.has(b.sha));
    const all = o.alone || isOpen(hiddenKey);
    const shown = quiet.filter((b, i) => all || (i < cap.quiet && o.now - b.t < QUIET_MS));
    hidden = quiet.length - shown.length;
    for (const b of shown) pick(b.name, b.sha, { t: b.t });
    // oldest tip first, so that a branch cut from another one leaves the other its commits
    for (const { tip, line: l } of [...picked.values()].sort(
      (a, b) => (bySha.get(a.tip)?.t ?? 0) - (bySha.get(b.tip)?.t ?? 0),
    )) {
      claim(l, tip);
      if (l.own.length || l.sessions.length) lines.push(l);
    }
  }
  // branches only the sessions know of
  for (const [name] of here) if (!lines.some((l) => l.branch === name && l.sessions.length)) lines.push(line(name));

  // ---------- which commits show ----------

  const pins = new Set<string>(o.show);
  for (const l of lines) {
    if (l.from) pins.add(l.from.sha);
    if (l.merge) pins.add(l.merge.sha);
  }
  const items: Item[] = [];
  const first = new Map<Line, Item>();
  const last = new Map<Line, Item>();
  for (const l of lines) {
    const trunk = l === lines[0] && !!history;
    const key = `commits:${l.id}`;
    const open = isOpen(key);
    const newest = l.own.length - (trunk ? cap.trunk : cap.commits);
    const shows = (c: GitCommit, i: number) => open || i >= newest || pins.has(c.sha);
    // the trunk goes back for ever: it starts at the first thing on it worth pointing at
    const start = trunk ? Math.max(0, l.own.findIndex(shows)) : 0;
    const add = (it: Omit<Item, "line" | "after">) => {
      const prev = last.get(l);
      const item: Item = { ...it, line: l, after: prev ? [prev.id] : l.from ? [l.from.sha] : [] };
      items.push(item);
      if (!prev) first.set(l, item);
      last.set(l, item);
    };
    let run: GitCommit[] = [];
    const fold = () => {
      const [only] = run;
      if (run.length === 1 && only) add({ id: only.sha, label: only.subject, commit: only });
      else if (only) add({ id: `${key}\n${only.sha}`, label: `${run.length} more`, toggle: key });
      run = [];
    };
    const drawn = l.own.slice(
      trunk && open
        ? Math.max(
            0,
            l.own.findIndex((c) => pins.has(c.sha)),
          )
        : start,
    );
    // an opened stretch says how to fold it again
    if (open && drawn.length > cap.commits) add({ id: `${key}\nclose`, label: "Fewer", toggle: key });
    for (const c of drawn) {
      if (shows(c, l.own.indexOf(c))) {
        fold();
        add({ id: c.sha, label: c.subject, commit: c });
      } else run.push(c);
    }
    fold();
  }
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const l of lines) {
    const end = last.get(l);
    if (l.merge && end) byId.get(l.merge.sha)?.after.push(end.id);
  }

  // ---------- where they go: a column after everything they come from, a row per line ----------

  const cols = new Map<string, number>();
  const colOf = (id: string): number => {
    const known = cols.get(id);
    if (known !== undefined) return known;
    cols.set(id, 0); // never asked for again before it is known: history has no loops
    const it = byId.get(id);
    const col = it?.after.length ? Math.max(...it.after.map(colOf)) + 1 : 0;
    cols.set(id, col);
    return col;
  };
  for (const i of items) colOf(i.id);
  const step = o.alone ? TREE.col : TREE.near;
  const X = (id: string) => TREE.pad + 8 + (cols.get(id) ?? 0) * step;
  const lastCol = Math.max(-1, ...cols.values());
  const headX = lastCol < 0 ? TREE.pad + 60 : TREE.pad + 8 + lastCol * step + TREE.reach;

  // under the line it left, the latest to leave nearest, so no line crosses another
  const order: Line[] = [];
  const place = (l: Line) => {
    order.push(l);
    const kids = lines.filter((k) => k.from?.line === l);
    kids.sort((a, b) => (cols.get(b.from?.sha ?? "") ?? 0) - (cols.get(a.from?.sha ?? "") ?? 0));
    for (const k of kids) place(k);
  };
  for (const l of lines) if (!l.from) place(l);

  const tree: RepoTree = {
    key: group.key,
    name: group.name,
    detail: group.detail,
    lines: [],
    dots: [],
    heads: [],
    names: [],
    hidden,
    toggle: hiddenKey,
    step,
    w: headX + TREE.head + TREE.pad,
    h: 0,
  };
  const Y = new Map<Line, number>();
  let top: number = TREE.title;
  for (const l of order) {
    const y = top + TREE.rise;
    Y.set(l, y);
    const more = `sessions:${l.id}`;
    const shown = isOpen(more) ? l.sessions : l.sessions.slice(0, cap.sessions);
    const left = l.sessions.length - shown.length;
    let h: number = TREE.row;
    if (l.tone !== "merged") {
      const tall = TREE.name + shown.length * TREE.session + (left ? TREE.more : 0);
      tree.heads.push({
        line: l.id,
        branch: l.branch,
        tone: l.tone,
        x: headX,
        y,
        h: tall,
        sessions: shown,
        more: left,
        toggle: more,
        ...(l.t ? { t: l.t } : {}),
      });
      h = Math.max(h, TREE.rise + tall);
    }
    top += h;
  }
  for (const l of order) {
    const y = Y.get(l) ?? 0;
    const [a, b] = [first.get(l), last.get(l)];
    const parent = l.from && Y.get(l.from.line);
    const end = b ? X(b.id) : headX;
    const stop = l.tone === "merged" || l.merge ? end : headX;
    let d: string;
    if (l.from && parent !== undefined) {
      const x = X(l.from.sha);
      d = `M${x},${parent} C${x + 16},${parent} ${x + 8},${y} ${x + 56},${y} H${stop}`;
    } else d = `M${a ? X(a.id) - (history ? 0 : 20) : TREE.pad + 8},${y} H${stop}`;
    let rest: string | undefined;
    if (l.merge && b) {
      const [mx, my] = [X(l.merge.sha), Y.get(lines[0] as Line) ?? 0];
      d += ` H${mx - 56} C${mx - 8},${y} ${mx - 16},${my} ${mx},${my}`;
      if (l.sessions.length) rest = `M${end},${y} H${headX}`;
    } else if (l.merge) rest = `M${l.from ? X(l.from.sha) + 56 : end},${y} H${headX}`;
    tree.lines.push({
      id: l.id,
      branch: l.branch,
      tone: l.tone,
      d,
      ...(rest ? { rest } : {}),
      ...(l.from ? { from: l.from.line.branch } : {}),
    });
    if (l.tone === "merged" && a) tree.names.push({ line: l.id, branch: l.branch, x: X(a.id), y: y + 8 });
  }
  for (const i of items)
    tree.dots.push({
      id: i.id,
      line: i.line.id,
      tone: i.line.tone,
      x: X(i.id),
      y: Y.get(i.line) ?? 0,
      label: i.label,
      ...(i.commit ? { commit: i.commit } : {}),
      ...(i.toggle ? { toggle: i.toggle } : {}),
    });
  tree.h = top + (hidden ? 30 : 10);
  return tree;
}

/** Every repository's tree, packed to fill a viewport of shape `aspect`. */
export function repoScene(trees: readonly RepoTree[], aspect = 1.6): RepoScene {
  const at = packColumns(trees, TREE.gap, aspect);
  const repos = trees.map((t, i) => ({ ...t, ...(at[i] as { x: number; y: number }) }));
  const bounds = cover(repos);
  const busy = repos.flatMap((r) =>
    r.heads
      .filter((h) => h.tone === "input" || h.tone === "active")
      .map((h) => ({ x: r.x + h.x, y: r.y + h.y - TREE.rise, w: TREE.head, h: h.h + TREE.rise })),
  );
  return { repos, bounds, focus: busy.length ? cover(busy) : bounds };
}
