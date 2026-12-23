// The canvas as text, for a model to read and move through: the same things the page draws, from the same models, each
// on a line that starts with its address (`place.ts`). Looking at an address says what it is and lists what is inside
// it, so everything can be reached from `all`, a step at a time. What the page folds away is listed here all the same:
// going to it opens it.

import { type CallRecord, callsOf, cardName } from "./card.ts";
import { digest, freshDigest } from "./digest.ts";
import { type DocOn, docsOfCall, filesOn, pathIn } from "./docs.ts";
import type { AgentEvent } from "./events.ts";
import { type FleetSession, statusLine, timeAgo } from "./fleet.ts";
import { type Addresses, addresses, type Place, shortNames } from "./place.ts";
import { type GitCommitDetail, type RepoGroup, type RepoHistory, repoTree } from "./repo.ts";
import { type Scene, SceneBuilder, type SceneNode } from "./scene.ts";
import { textOf } from "./text.ts";
import { type Ticket, type TicketList, ticketsBySession } from "./tickets.ts";
import { WorkspaceTimeline } from "./workspace.ts";

/** What there is to read. The bridge fills it in; nothing is asked for until it is looked at. */
export interface World {
  now: number;
  groups: RepoGroup[];
  history(g: RepoGroup): Promise<RepoHistory | null>;
  tickets(g: RepoGroup): Promise<TicketList | null>;
  commit(g: RepoGroup, sha: string): Promise<GitCommitDetail | null>;
  /** a session's recording; empty when there is none */
  events(session: string): AgentEvent[];
  /** whether a session's recording holds this text anywhere, whatever its case: cheaper than reading it */
  mentions(session: string, text: string): Promise<boolean>;
}

/** What the person has in front of them, as the page reports it: addresses in full. */
export interface CanvasView {
  /** what the canvas shows */
  at: string;
  /** what is open beside it or selected on it */
  looked?: string;
  /** what is inside the window, top to bottom */
  seen: string[];
}

/** One thing on the canvas. */
export interface Thing {
  place: Place;
  /** its address in full, and as a model reads it */
  path: string;
  short: string;
  name: string;
  line: string;
}

const PAGE_LINES = 120;
const PAGE_CHARS = 20_000;
const LINE_CHARS = 1000;
/** Cards listed as in view, agents opened to find a text in what they did, and cards found in each. */
const SEEN = 40;
const DEEP = 12;
const PER_AGENT = 4;

const clip = (s: string, n: number) => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n - 1).trimEnd()}…` : flat;
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const WORD = { input: "WAITING", active: "WORKING", idle: "idle" } as const;

const counts = (list: readonly FleetSession[]): string => {
  const n = (a: FleetSession["attention"]) => list.filter((f) => f.attention === a).length;
  const some = [
    [n("input"), "waiting"],
    [n("active"), "working"],
    [n("idle"), "idle"],
  ].flatMap(([c, w]) => (c ? [`${c} ${w}`] : []));
  return `${plural(list.length, "agent")}${some.length ? `: ${some.join(", ")}` : ""}`;
};

/** One page of a text, which says where the rest is. */
function paged(lines: readonly string[], page: number): string {
  const pages: string[][] = [[]];
  let size = 0;
  for (const raw of lines) {
    const line = raw.length > LINE_CHARS ? `${raw.slice(0, LINE_CHARS)}…` : raw;
    const last = pages.at(-1) as string[];
    if (last.length >= PAGE_LINES || size + line.length > PAGE_CHARS) {
      pages.push([line]);
      size = line.length;
    } else {
      last.push(line);
      size += line.length + 1;
    }
  }
  const at = Math.min(Math.max(1, Math.floor(page) || 1), pages.length);
  const note = pages.length > 1 ? [`(page ${at} of ${pages.length}; ask for another page to see the rest)`] : [];
  return [...(pages[at - 1] ?? []), ...note].join("\n");
}

// ---------- an agent's canvas ----------

interface Card {
  /** its id in an address: another agent of the session than the first goes before it */
  id: string;
  node: SceneNode;
  scene: Scene;
  events: readonly AgentEvent[];
}

const SKIP = new Set<SceneNode["type"]>(["goal", "colhead", "fold", "dot", "territory", "commons"]);

/** Every card of a session's canvas in reading order, whatever is folded there. */
export function cardsOf(events: AgentEvent[]): Card[] {
  const tl = new WorkspaceTimeline();
  tl.load(events);
  tl.seek(tl.total);
  return tl.agentIds().flatMap((agent, i) => {
    const { state, events: own } = tl.peek(agent);
    const frames = new Map<string, boolean>();
    let scene = new SceneBuilder().build(state, tl.vt, { frames });
    // what is folded can hold more that is folded
    for (let round = 0; round < 12; round++) {
      const closed = scene.nodes.flatMap((n) =>
        n.type === "fold" && !n.open
          ? [n.toggle]
          : (n.type === "turn" && n.many && !n.open) || (n.type === "call" && n.frame?.collapsed)
            ? [n.id]
            : [],
      );
      const fresh = closed.filter((k) => !frames.has(k));
      if (!fresh.length) break;
      for (const k of fresh) frames.set(k, true);
      scene = new SceneBuilder().build(state, tl.vt, { frames });
    }
    const { lanes } = scene;
    const lane = (n: SceneNode) => (n.type === "turn" ? -1 : n.x >= lanes.out.x ? 2 : n.x >= lanes.do.x ? 1 : 0);
    return scene.nodes
      .filter((n) => !SKIP.has(n.type))
      .sort((a, b) => (a.turn ?? 0) - (b.turn ?? 0) || lane(a) - lane(b) || a.y - b.y || a.x - b.x)
      .map((node) => ({ id: i ? `${agent}~${node.id}` : node.id, node, scene, events: own }));
  });
}

/** What a card says, in a line. */
function cardSays(n: SceneNode): string {
  switch (n.type) {
    case "turn":
      return `TURN ${n.n}, from ${n.by === "You" ? "the person" : n.by}: "${clip(n.text, 200)}"`;
    case "source":
      return `read "${clip(n.title, 90)}"${n.url && n.url !== n.title ? ` (${clip(n.url, 120)})` : ""}`;
    case "query":
      return `searched "${clip(n.label, 120)}", ${plural(n.results, "result")}`;
    case "call":
      return [
        clip(n.label, 140),
        n.waiting ? "WAITING for an answer" : n.status === "done" ? "" : n.status,
        clip(n.out, 100),
      ]
        .filter(Boolean)
        .join("; ");
    case "answer":
      return n.text ? `answered: "${clip(n.text, 240)}"` : "answer still to come";
    case "changes":
      return `changed ${n.files.map((f) => `${f.file} +${f.added} -${f.removed}`).join(", ")}`;
    case "next":
      return [`set off: ${n.label}`, clip(n.detail, 120), n.status].filter(Boolean).join("; ");
    case "figure":
      return `figure "${n.label}": ${n.value}`;
    case "thought":
      return `thought: "${clip(n.text, 140)}"`;
    default:
      return `${n.type}: ${clip(cardName(n), 140)}`;
  }
}

const pretty = (v: unknown) => (typeof v === "string" ? v : (JSON.stringify(v, null, 1) ?? ""));
const callText = (c: CallRecord) => [
  `Call ${c.name}:`,
  ...pretty(c.input).split("\n"),
  c.result ? (c.result.isError ? "Error:" : "Result:") : "No result yet.",
  ...(c.result ? textOf(c.result.text).split("\n") : []),
];

// ---------- the canvas ----------

export class Legible {
  readonly at: Addresses;
  private world: World;
  private cards = new Map<string, Card[]>();

  constructor(world: World) {
    this.world = world;
    this.at = addresses(world.groups);
  }

  /** The thing at an address, or null. */
  async thing(path: string): Promise<Thing | null> {
    const place = this.at.read(path);
    return place && this.thingAt(place);
  }

  /** What is at an address, and what is inside it. */
  async look(path: string, page = 1): Promise<string> {
    const t = await this.thing(path);
    if (!t) return `Nothing is at "${clip(path, 200)}". Look at "all", or find it by words.`;
    const { place: p } = t;
    if (p.session) return paged([t.line, ...(p.card ? this.card(p) : this.agent(p.session))], page);
    const g = this.group(p.repo);
    if (!g) return paged(await this.all(), page);
    const inside = p.branch
      ? await this.branch(g, p.branch)
      : p.sha
        ? await this.commit(g, p.sha)
        : p.ticket
          ? await this.ticket(g, p.ticket)
          : p.file
            ? this.file(g, p.file)
            : await this.repo(g);
    return paged([t.line, ...inside], page);
  }

  /** Everything whose line has all these words, then what agents read, ran and wrote that holds the text as it is. */
  async find(text: string, inside = "all", page = 1): Promise<string> {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const within = this.at.read(inside);
    if (!words.length) return "Say what to find.";
    if (!within) return `Nothing is at "${clip(inside, 200)}".`;
    const has = (line: string) => words.every((w) => line.toLowerCase().includes(w));
    const groups = this.world.groups.filter((g) => within.repo === undefined || g.key === within.repo);
    const lines: string[] = [];
    let deep: FleetSession[];
    if (within.session) deep = this.sessions().filter((f) => f.session.id === within.session);
    else {
      for (const g of groups) {
        const list = await this.world.tickets(g);
        const history = await this.world.history(g);
        lines.push(
          this.repoLine(g),
          ...g.sessions.map((f) => this.agentLine(f, list)),
          ...(list?.tickets ?? []).map((x) => this.ticketLine(g, list as TicketList, x)),
          ...this.branches(g, history).map((x) => x.line.trim()),
          ...(history?.commits ?? []).map((c) => this.commitLine(g, c)),
          ...filesOn(g, this.world.now).map((d) => this.fileLine(g, d)),
        );
      }
      deep = groups.flatMap((g) => g.sessions);
    }
    const found = lines.filter(has);
    const holding: FleetSession[] = [];
    for (const f of deep) if (await this.world.mentions(f.session.id, text.trim())) holding.push(f);
    const most = within.session ? Number.POSITIVE_INFINITY : PER_AGENT;
    const opened = holding.slice(0, DEEP);
    for (const f of opened) {
      const id = f.session.id;
      const hits = this.cardsIn(id).flatMap((c) => {
        const line = this.cardLine(id, c);
        const said = [cardText(c.node), ...callsOf(c.events, c.node.toolIds ?? []).flatMap(callText)].join("\n");
        const i = said.toLowerCase().indexOf(text.trim().toLowerCase());
        if (i < 0) return has(line) ? [line] : [];
        return [`${line}\n    …${clip(said.slice(Math.max(0, i - 60), i + 120), 180)}…`];
      });
      if (!hits.length) continue;
      found.push(`In ${this.agentLine(f)}`, ...hits.slice(0, most).map((h) => `  ${h}`));
      if (hits.length > most)
        found.push(`  ${hits.length - most} more in it: find again inside ${this.short({ session: id })}`);
    }
    if (holding.length > opened.length)
      found.push(
        `${holding.length - opened.length} more agents have it in what they did: narrow it to one repository.`,
      );
    return found.length ? paged(found, page) : `Nothing has "${clip(text, 100)}".`;
  }

  /** What the person has in front of them. */
  async view(v: CanvasView): Promise<string> {
    const at = await this.thing(v.at);
    const looked = v.looked ? await this.thing(v.looked) : null;
    const seen: string[] = [];
    for (const path of v.seen.slice(0, SEEN)) {
      const t = await this.thing(path);
      if (t) seen.push(t.line);
    }
    return [
      `The canvas shows: ${at?.line ?? "something that is not on the fleet"}`,
      ...(looked ? [`Open beside it: ${looked.line}`] : []),
      ...(seen.length ? ["In the window:", ...seen.map((l) => `  ${l}`)] : []),
      ...(v.seen.length > SEEN ? [`  and ${v.seen.length - SEEN} more`] : []),
    ].join("\n");
  }

  // ---------- lines ----------

  private short = (p: Place) => this.at.write(p, true);
  private group = (key: string | undefined) => this.world.groups.find((g) => g.key === key);
  private sessions = () => this.world.groups.flatMap((g) => g.sessions);
  private made = (g: RepoGroup, subject: string) => g.sessions.filter((f) => f.session.commits?.includes(subject));

  private async thingAt(p: Place): Promise<Thing | null> {
    const as = (place: Place, name: string, line: string): Thing => ({
      place,
      path: this.at.write(place),
      short: this.short(place),
      name,
      line,
    });
    if (p.session) {
      const f = this.sessions().find((x) => x.session.id === p.session);
      if (!f) return null;
      if (!p.card) {
        const g = this.world.groups.find((x) => x.sessions.includes(f));
        return as(p, f.session.title, this.agentLine(f, g && (await this.world.tickets(g))));
      }
      const c = this.cardAt(p.session, p.card);
      if (!c) return null;
      const t = as({ session: p.session, card: c.id }, cardName(c.node), this.cardLine(p.session, c));
      return { ...t, short: this.cardPath(p.session, c.id) };
    }
    if (p.repo === undefined)
      return as(
        {},
        "All repositories",
        `all: ${plural(this.world.groups.length, "repository", "repositories")}, ${counts(this.sessions())}`,
      );
    const g = this.group(p.repo);
    if (!g) return null;
    if (p.ticket) {
      const list = await this.world.tickets(g);
      const t = list?.tickets.find((x) => x.id === p.ticket);
      return t && list ? as(p, `${t.id} ${t.title}`, this.ticketLine(g, list, t)) : null;
    }
    if (p.file) {
      const d = filesOn(g, this.world.now).find((x) => x.mark.file === p.file);
      return d ? as(p, p.file, this.fileLine(g, d)) : null;
    }
    const history = p.branch || p.sha ? await this.world.history(g) : null;
    if (p.branch) {
      const b = this.branches(g, history).find((x) => x.branch === p.branch);
      return b ? as(p, b.branch, b.line.trim()) : null;
    }
    if (p.sha) {
      const { sha } = p;
      const c = history?.commits.find((x) => x.sha.startsWith(sha));
      return c ? as({ repo: g.key, sha: c.sha }, c.subject, this.commitLine(g, c)) : null;
    }
    return as(p, g.name, this.repoLine(g));
  }

  private repoLine(g: RepoGroup): string {
    return `${this.short({ repo: g.key })}  REPOSITORY ${g.name}${g.detail && g.detail !== g.name ? ` (${g.detail})` : ""}; ${counts(g.sessions)}`;
  }

  private agentLine(f: FleetSession, list?: TicketList | null): string {
    const s = f.session;
    const ticket = list ? ticketsBySession(list, [f]).get(s.id) : undefined;
    const g = this.world.groups.find((x) => x.sessions.includes(f));
    return [
      `${this.short({ session: s.id })}  AGENT ${WORD[f.attention]} "${clip(s.title, 100)}"`,
      statusLine(f, this.world.now),
      g && `in ${this.short({ repo: g.key })}`,
      s.branch && `branch ${s.branch}`,
      ticket && `ticket ${ticket}`,
      s.task && `task ${s.task}`,
      s.host && `on ${s.host}`,
      s.origin === "external" &&
        `runs outside Argus: ${s.answerable ? "answer it in its panel or" : "answer it"} where it runs, it has no Talk to it`,
    ]
      .filter(Boolean)
      .join("; ");
  }

  private ticketLine(g: RepoGroup, list: TicketList, t: Ticket): string {
    const on = ticketsBySession(list, g.sessions);
    const agents = g.sessions.filter((f) => on.get(f.session.id) === t.id);
    return [
      `${this.short({ repo: g.key, ticket: t.id })}  TICKET ${t.state} "${clip(t.title, 100)}"`,
      t.assignee && `assigned to ${t.assignee}`,
      t.blockedBy.length && `waits for ${t.blockedBy.join(", ")}`,
      agents.length
        ? `on it: ${agents.map((f) => this.short({ session: f.session.id })).join(", ")}`
        : "no agent on it",
    ]
      .filter(Boolean)
      .join("; ");
  }

  private commitLine(g: RepoGroup, c: { sha: string; subject: string; author: string; t: number }): string {
    const by = this.made(g, c.subject).map((f) => this.short({ session: f.session.id }));
    return `${this.short({ repo: g.key, sha: c.sha })}  COMMIT "${clip(c.subject, 100)}"; ${c.author}, ${timeAgo(c.t, this.world.now)}${by.length ? `; made by ${by.join(", ")}` : ""}`;
  }

  private fileLine(g: RepoGroup, { mark: m, f, now }: DocOn): string {
    const did = m.act === "write" ? (now ? "being written" : "written") : now ? "being read" : "read";
    return `${this.short({ repo: g.key, file: m.file ?? "" })}  FILE ${did} by ${this.short({ session: f.session.id })}, ${timeAgo(m.t, this.world.now)}`;
  }

  /** The branches as the tree draws them, each under the one it left. */
  private branches(g: RepoGroup, history: RepoHistory | null): { branch: string; line: string; shas: string[] }[] {
    const all = [history?.trunk ?? "", ...(history?.branches ?? []).map((b) => b.name)];
    const open = new Set([`branches:${g.key}`, ...all.map((b) => `commits:${g.key}\n${b}`)]);
    const { lines, dots } = repoTree(g, history, {
      now: this.world.now,
      open,
      alone: true,
      show: history?.commits.map((c) => c.sha) ?? [],
    });
    const depth = new Map<string, number>();
    return lines.flatMap((l) => {
      const deep = l.from === undefined ? 0 : (depth.get(l.from) ?? 0) + 1;
      depth.set(l.branch, deep);
      if (!l.branch) return [];
      const shas = dots.flatMap((d) => (d.line === l.id && d.commit ? [d.commit.sha] : [])).reverse();
      const [tip] = shas;
      const on = g.sessions.filter((f) => f.session.branch === l.branch);
      const line = [
        `${this.short({ repo: g.key, branch: l.branch })}  BRANCH ${l.branch === history?.trunk ? "trunk" : l.tone === "merged" ? "merged" : ""}`.trimEnd(),
        l.from && `from ${l.from}`,
        shas.length && `${plural(shas.length, "commit")}, newest ${tip?.slice(0, 7)}`,
        on.length ? counts(on) : "no agent on it",
      ]
        .filter(Boolean)
        .join("; ");
      return [{ branch: l.branch, line: `${"  ".repeat(deep)}${line}`, shas }];
    });
  }

  private cardLine(session: string, c: Card): string {
    return `${this.cardPath(session, c.id)}  ${cardSays(c.node)}`;
  }
  private cardPath(session: string, id: string): string {
    return this.short({ session, card: shortNames(this.cardsIn(session).map((c) => c.id)).short(id) });
  }

  // ---------- what is inside ----------

  private async all(): Promise<string[]> {
    const all = this.sessions();
    const some = async (title: string, a: FleetSession["attention"]) => {
      const list = all.filter((f) => f.attention === a);
      return list.length ? ["", `${title}:`, ...list.map((f) => this.agentLine(f))] : [];
    };
    return [
      `all: ${plural(this.world.groups.length, "repository", "repositories")}, ${counts(all)}`,
      ...this.world.groups.map((g) => this.repoLine(g)),
      ...(await some("Waiting for someone", "input")),
      ...(await some("Working", "active")),
      ...(await some("Idle", "idle")),
    ];
  }

  private async repo(g: RepoGroup): Promise<string[]> {
    const [history, list] = [await this.world.history(g), await this.world.tickets(g)];
    const branches = this.branches(g, history);
    const files = filesOn(g, this.world.now);
    return [
      "",
      "Agents, the ones that need someone first:",
      ...g.sessions.map((f) => this.agentLine(f, list)),
      ...(branches.length ? ["", "Branches, each under the one it left:", ...branches.map((b) => b.line)] : []),
      ...(list?.tickets.length
        ? [
            "",
            `Tickets, ${[list.about, list.source].filter(Boolean).join(" in ")}:`,
            ...list.tickets.map((t) => this.ticketLine(g, list, t)),
          ]
        : list?.note
          ? ["", `Tickets: ${list.note}`]
          : []),
      ...(files.length
        ? ["", "Files agents read or wrote, the latest first:", ...files.map((d) => this.fileLine(g, d))]
        : []),
    ];
  }

  private async branch(g: RepoGroup, name: string): Promise<string[]> {
    const history = await this.world.history(g);
    const shas = new Set(this.branches(g, history).find((b) => b.branch === name)?.shas);
    const on = g.sessions.filter((f) => f.session.branch === name);
    return [
      ...(on.length ? ["", "Agents on it:", ...on.map((f) => this.agentLine(f))] : []),
      ...(shas.size
        ? [
            "",
            "Commits, newest first:",
            ...(history?.commits ?? []).filter((c) => shas.has(c.sha)).map((c) => this.commitLine(g, c)),
          ]
        : []),
    ];
  }

  private async commit(g: RepoGroup, sha: string): Promise<string[]> {
    const [c, history] = [await this.world.commit(g, sha), await this.world.history(g)];
    if (!c) return [];
    const next = history?.commits.filter((x) => x.parents.includes(sha)) ?? [];
    const before = history?.commits.filter((x) => c.parents.includes(x.sha)) ?? [];
    return [
      ...(c.body ? ["", ...c.body.split("\n")] : []),
      ...(before.length ? ["", "Came from:", ...before.map((x) => this.commitLine(g, x))] : []),
      ...(next.length ? ["", "Led to:", ...next.map((x) => this.commitLine(g, x))] : []),
      ...c.files.flatMap((f) => ["", `FILE ${f.file} +${f.added} -${f.removed}`, ...f.lines]),
    ];
  }

  /** Who had a file open, and the cards on their canvases where they did. */
  private file(g: RepoGroup, path: string): string[] {
    const on = g.sessions.filter((f) => f.session.docs?.some((d) => d.file === path));
    return on.flatMap((f) => {
      const { id, cwd, repo } = f.session;
      const cards = this.cardsIn(id).filter((c) =>
        callsOf(c.events, c.node.toolIds ?? []).some((x) =>
          docsOfCall(x.name, (x.input ?? {}) as Record<string, unknown>).some(
            (d) => d.file !== undefined && pathIn(d.file, { cwd, repo }) === path,
          ),
        ),
      );
      return ["", this.agentLine(f), ...cards.map((c) => `  ${this.cardLine(id, c)}`)];
    });
  }

  private async ticket(g: RepoGroup, id: string): Promise<string[]> {
    const list = await this.world.tickets(g);
    const t = list?.tickets.find((x) => x.id === id);
    if (!list || !t) return [];
    const on = ticketsBySession(list, g.sessions);
    const agents = g.sessions.filter((f) => on.get(f.session.id) === id);
    const part = (title: string, some: Ticket[]) =>
      some.length ? ["", title, ...some.map((x) => this.ticketLine(g, list, x))] : [];
    return [
      ...(agents.length ? ["", "Agents on it:", ...agents.map((f) => this.agentLine(f))] : []),
      ...(t.description ? ["", ...t.description.split("\n")] : []),
      ...part(
        "Waits for:",
        list.tickets.filter((x) => t.blockedBy.includes(x.id)),
      ),
      ...part(
        "Blocks:",
        list.tickets.filter((x) => x.blockedBy.includes(id)),
      ),
    ];
  }

  private digest(session: string) {
    const d = freshDigest();
    for (const e of this.world.events(session)) digest(d, e);
    return d;
  }

  private agent(id: string): string[] {
    const f = this.sessions().find((x) => x.session.id === id) as FleetSession;
    const d = this.digest(id);
    const parent = this.sessions().find((x) => x.session.id === f.session.parent);
    return [
      ...(d.asked ? [`Last asked: "${clip(d.asked, 600)}"`] : []),
      ...d.waiting.map((w) => `It waits on someone: ${clip(w.text, 600)}`),
      ...(d.said ? [`Last said: "${clip(d.said, 600)}"`] : []),
      ...(d.plan.length ? ["Plan:", ...d.plan.map((p) => `  [${p.status}] ${clip(p.text, 160)}`)] : []),
      ...(parent ? [`Started by ${this.agentLine(parent)}`] : []),
      ...f.children.map((c) => `Started ${this.agentLine(c)}`),
      "",
      "What it did, in order:",
      ...this.cardsIn(id).map((c) =>
        c.node.type === "turn"
          ? this.cardLine(id, c)
          : `${c.node.scope && c.node.scope !== "main" ? "    " : "  "}${this.cardLine(id, c)}`,
      ),
    ];
  }

  private cardsIn(session: string): Card[] {
    let known = this.cards.get(session);
    if (!known) {
      known = cardsOf(this.world.events(session));
      this.cards.set(session, known);
    }
    return known;
  }
  private cardAt(session: string, name: string): Card | null {
    const cards = this.cardsIn(session);
    const id = shortNames(cards.map((c) => c.id)).full(name);
    return cards.find((c) => c.id === id) ?? null;
  }

  private card({ session = "", card = "" }: Place): string[] {
    const c = this.cardAt(session, card);
    if (!c) return [];
    const { node: n, scene } = c;
    const cards = this.cardsIn(session).filter((x) => x.scene === scene);
    const ends = (title: string, mine: "from" | "to", other: "from" | "to") => {
      const ids = new Set(scene.edges.filter((e) => e[mine] === n.id).map((e) => e[other]));
      const list = cards.filter((x) => ids.has(x.node.id)).map((x) => `  ${this.cardLine(session, x)}`);
      return list.length ? [title, ...list] : [];
    };
    const text = cardText(n);
    return [
      ...ends("Came from:", "to", "from"),
      ...ends("Led to:", "from", "to"),
      ...(text ? ["", ...text.split("\n")] : []),
      ...callsOf(c.events, n.toolIds ?? []).flatMap((x) => ["", ...callText(x)]),
    ];
  }
}

/** The words on a card itself, in full, beyond the calls behind it. */
function cardText(n: SceneNode): string {
  switch (n.type) {
    case "turn":
    case "answer":
    case "thought":
      return n.text;
    case "deliverable":
      return [n.goal, n.bottom?.line, ...n.steps.map((s) => `[${s.status}] ${s.label}${s.note ? `: ${s.note}` : ""}`)]
        .filter(Boolean)
        .join("\n");
    default:
      return "";
  }
}
