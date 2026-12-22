// The team canvas: every agent in the workspace on one graph. Each agent's own scene becomes a territory, side by
// side in roster order, under a header with its name and what it is doing. Sources more than one agent read are
// pulled up into a commons strip above the territories, with an edge down to each agent's copy. Renderers consume
// the resulting `TeamScene` (a `Scene` plus its territories), never `RunState`.

import type { Bounds } from "./camera.ts";
import { type CursorStatus, cursorStatus, cursorVerb } from "./cursor.ts";
import type { AgentProfile, ConsultStatus } from "./events.ts";
import {
  edgePath,
  LANE_ORDER,
  type Scene,
  SceneBuilder,
  type SceneCursor,
  type SceneEdge,
  type SceneNode,
  type SceneOptions,
} from "./scene.ts";
import { SpatialIndex } from "./spatial.ts";
import type { RunState } from "./state.ts";

export interface TeamAgent {
  profile: AgentProfile;
  state: RunState;
}

export interface Territory {
  agent: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** where the agent's work is happening, in team coordinates */
  focus: Bounds;
  status: CursorStatus;
}

export interface TeamScene extends Scene {
  territories: Territory[];
}

/** What the team canvas needs to know about a consult to draw it. */
export interface TeamConsult {
  id: string;
  from: string;
  to: string;
  toolUseId?: string;
  status: ConsultStatus;
}

export interface TeamOptions {
  frames?: SceneOptions["frames"];
  /** agents left off the canvas */
  hidden?: ReadonlySet<string>;
  /** agent-to-agent consults: an edge from the asker's card to the turn the asked agent took to answer */
  consults?: readonly TeamConsult[];
}

/** Inner padding of a territory, its header's height, and the gap between territories. */
export const TERRITORY = { pad: 48, header: 64, gap: 160 } as const;
export const COMMONS = { w: 260, h: 56, gap: 16, below: 120 } as const;

/** A node's id on the team canvas: its agent, then its id in that agent's own scene. */
export const teamId = (agent: string, id: string): string => `${agent}|${id}`;

/** Moves every absolute coordinate pair in an SVG path (the M and C commands `edgePath` writes). */
export function translatePath(d: string, dx: number, dy: number): string {
  if (!dx && !dy) return d;
  return d.replace(/(-?[\d.]+(?:e-?\d+)?),(-?[\d.]+(?:e-?\d+)?)/g, (_, x, y) => `${+x + dx},${+y + dy}`);
}

const shift = (b: Bounds, dx: number, dy: number): Bounds => ({
  x0: b.x0 + dx,
  y0: b.y0 + dy,
  x1: b.x1 + dx,
  y1: b.y1 + dy,
});

/** Everything an agent's scene draws: its content bounds plus the lane headers above them. */
function extent(sc: Scene): Bounds {
  const b = { ...sc.bounds };
  for (const n of sc.nodes) {
    if (n.type !== "colhead") continue;
    b.x0 = Math.min(b.x0, n.x);
    b.y0 = Math.min(b.y0, n.y);
    b.x1 = Math.max(b.x1, n.x + n.w);
    b.y1 = Math.max(b.y1, n.y + n.h);
  }
  return b;
}

const NO_LANES = Object.fromEntries(LANE_ORDER.map((l) => [l, { x: 0, w: 0 }])) as Scene["lanes"];

export class TeamSceneBuilder {
  /** one builder per agent, so each territory keeps its reused bands */
  private builders = new Map<string, SceneBuilder>();

  /** Forgets every territory's cached bands, for a new run. */
  reset(): void {
    this.builders.clear();
  }

  build(agents: readonly TeamAgent[], vt: number, opts: TeamOptions = {}): TeamScene {
    const parts = agents
      .filter((a) => !opts.hidden?.has(a.profile.id))
      .map((a) => {
        const id = a.profile.id;
        let b = this.builders.get(id);
        if (!b) {
          b = new SceneBuilder();
          this.builders.set(id, b);
        }
        const sc = b.build(a.state, vt, { frames: opts.frames, actor: id });
        // the agent's source cards by URL, for the commons
        const sources = new Map<string, Extract<SceneNode, { type: "source" }>>();
        for (const n of sc.nodes) if (n.type === "source" && n.url && !sources.has(n.url)) sources.set(n.url, n);
        return { a, sc, ext: extent(sc), sources };
      });

    // sources two or more agents have on their canvas, in the order the first of them found it
    const owners = new Map<string, string[]>();
    for (const p of parts)
      for (const url of p.sources.keys()) {
        const o = owners.get(url);
        if (o) o.push(p.a.profile.id);
        else owners.set(url, [p.a.profile.id]);
      }
    const shared = [...owners].filter(([, o]) => o.length > 1);

    const widths = parts.map((p) => p.ext.x1 - p.ext.x0 + 2 * TERRITORY.pad);
    const span = widths.reduce((s, w) => s + w, 0) + TERRITORY.gap * Math.max(0, parts.length - 1);
    const perRow = Math.max(1, Math.floor((span + COMMONS.gap) / (COMMONS.w + COMMONS.gap)));
    const rows = Math.ceil(shared.length / perRow);
    const top = rows ? rows * (COMMONS.h + COMMONS.gap) - COMMONS.gap + COMMONS.below : 0;

    const nodes: SceneNode[] = [];
    const edges: SceneEdge[] = [];
    const cursors: SceneCursor[] = [];
    const territories: Territory[] = [];

    let x = 0;
    parts.forEach(({ a, sc, ext }, i) => {
      const agent = a.profile.id;
      const w = widths[i] ?? 0;
      const h = TERRITORY.header + (ext.y1 - ext.y0) + 2 * TERRITORY.pad;
      const dx = x + TERRITORY.pad - ext.x0;
      const dy = top + TERRITORY.header + TERRITORY.pad - ext.y0;
      const status = cursorStatus(a.state, vt);
      nodes.push({
        id: teamId(agent, "territory"),
        type: "territory",
        agent,
        ref: "territory",
        urls: [],
        x,
        y: top,
        w,
        h,
        name: a.profile.name,
        role: a.profile.role,
        color: a.profile.color,
        status,
        verb: cursorVerb(a.state, status),
      });
      for (const n of sc.nodes)
        nodes.push({
          ...n,
          id: teamId(agent, n.id),
          ref: n.id,
          agent,
          x: n.x + dx,
          y: n.y + dy,
          ...(n.from && n.from !== "cursor" ? { from: teamId(agent, n.from) } : {}),
        });
      for (const e of sc.edges)
        edges.push({
          ...e,
          id: teamId(agent, e.id),
          d: translatePath(e.d, dx, dy),
          agent,
          ...(e.from ? { from: teamId(agent, e.from) } : {}),
          ...(e.to ? { to: teamId(agent, e.to) } : {}),
        });
      for (const c of sc.cursors) cursors.push({ ...c, x: c.x + dx, y: c.y + dy });
      territories.push({ agent, x, y: top, w, h, focus: shift(sc.focus, dx, dy), status });
      x += w + TERRITORY.gap;
    });

    const byId = new Map(nodes.map((n) => [n.id, n]));

    // the commons: one card per shared source, an edge down to each agent's copy
    shared.forEach(([url, who], i) => {
      const first = parts.find((p) => p.a.profile.id === who[0])?.sources.get(url);
      const card: SceneNode = {
        id: `commons|${url}`,
        type: "commons",
        urls: [url],
        url,
        domain: first?.domain ?? "",
        title: first?.title ?? url,
        owners: who,
        x: (i % perRow) * (COMMONS.w + COMMONS.gap),
        y: Math.floor(i / perRow) * (COMMONS.h + COMMONS.gap),
        w: COMMONS.w,
        h: COMMONS.h,
      };
      nodes.push(card);
      byId.set(card.id, card);
      for (const agent of who) {
        const copy = parts.find((p) => p.a.profile.id === agent)?.sources.get(url);
        const d = copy && edgePath(card, byId.get(teamId(agent, copy.id)), "down");
        if (d) edges.push({ id: `e:shared:${agent}:${url}`, kind: "shared", d, urls: [url], agent });
      }
    });

    // consults: from the asker's consult card to where the asked agent answered (its turn, or its goal card)
    for (const c of opts.consults ?? []) {
      const asked = parts.find((p) => p.a.profile.id === c.to);
      if (!c.toolUseId || !asked || !parts.some((p) => p.a.profile.id === c.from)) continue;
      // the call may be folded away: its agent's scene knows which card stands for it
      const asker = parts.find((p) => p.a.profile.id === c.from)?.sc.byId.get(`w:${c.toolUseId}`);
      const card = asker && byId.get(teamId(c.from, asker.id));
      const turn = asked.a.state.threads.get(c.id);
      const target = (turn !== undefined && byId.get(teamId(c.to, `turn:${turn}`))) || byId.get(teamId(c.to, "goal"));
      const d = edgePath(card, target);
      if (d) edges.push({ id: `e:consult:${c.id}`, kind: "consult", d, urls: [], agent: c.from });
    }

    const bounds: Bounds = { x0: 0, y0: 0, x1: Math.max(0, span), y1: 0 };
    for (const t of territories) bounds.y1 = Math.max(bounds.y1, t.y + t.h);
    if (!territories.length) bounds.y1 = top;

    // the area of active work: every working or waiting agent's focus; the whole team when nobody is
    const busy = territories.filter((t) => t.status === "working" || t.status === "waiting");
    const focus = busy.length
      ? busy.reduce(
          (f, t) => ({
            x0: Math.min(f.x0, t.focus.x0),
            y0: Math.min(f.y0, t.focus.y0),
            x1: Math.max(f.x1, t.focus.x1),
            y1: Math.max(f.y1, t.focus.y1),
          }),
          { ...(busy[0] as Territory).focus },
        )
      : bounds;

    const lead = cursors[0];
    return {
      nodes,
      edges,
      byId,
      index: new SpatialIndex(nodes.filter((n) => n.type !== "thought")),
      cursor: lead ? { x: lead.x, y: lead.y, visible: lead.visible } : { x: 0, y: 0, visible: false },
      cursors,
      bounds,
      bands: [],
      lanes: NO_LANES,
      focus,
      now: bounds,
      territories,
    };
  }
}

export function buildTeamScene(agents: readonly TeamAgent[], vt: number, opts: TeamOptions = {}): TeamScene {
  return new TeamSceneBuilder().build(agents, vt, opts);
}
