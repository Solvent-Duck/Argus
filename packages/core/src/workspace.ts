// A workspace: several dedicated agents sharing one clock, one recording and one chat thread.
// Each agent's events (tagged `agent`) fold into that agent's own Timeline, so every agent has its own canvas.
// Workspace events (roster, consults) are tracked here. Recordings without agent tags are one default agent.

import {
  type AgentEvent,
  type AgentProfile,
  type ArgusConsult,
  type ArgusConsultReply,
  type ArgusEvent,
  type ArgusRoster,
  type ConsultStatus,
  DEFAULT_AGENT,
  DEFAULT_PROFILE,
} from "./events.ts";
import { normalizeTimes } from "./jsonl.ts";
import type { ChatItem } from "./state.ts";
import { Timeline } from "./timeline.ts";

const EMPTY = new Timeline();

export const agentOf = (ev: AgentEvent): string =>
  typeof ev.agent === "string" && ev.agent ? ev.agent : DEFAULT_AGENT;

const WORKSPACE_ONLY = new Set(["roster", "consult", "consult_reply", "note", "header"]);
const isWorkspaceEvent = (ev: AgentEvent): ev is ArgusEvent =>
  ev.type === "argus" && WORKSPACE_ONLY.has(String(ev.subtype));

export interface Consult {
  id: string;
  from: string;
  to: string;
  question: string;
  t: number;
  depth: number;
  /** the asker's consult_agent call */
  toolUseId?: string;
  status: ConsultStatus;
  reply?: { text: string; t: number };
}

/** A chat item with the agent it belongs to, for the shared thread. */
export interface ThreadItem {
  agent: string;
  item: ChatItem;
}

export class WorkspaceTimeline {
  events: AgentEvent[] = [];
  vt = 0;
  /** roster and consult events only: scanned on every seek, so kept apart from the agents' events */
  private ws: ArgusEvent[] = [];
  private agents = new Map<string, Timeline>();
  private order: string[] = [];
  private own = 0;
  private rosterAt: AgentProfile[] = [DEFAULT_PROFILE];
  private consultsAt: Consult[] = [];
  private threadCache: { rev: number; items: ThreadItem[] } | null = null;

  get total(): number {
    return this.events.at(-1)?._t ?? 0;
  }

  /** Bumps whenever any agent's state or the roster changes. */
  get rev(): number {
    let r = this.own;
    for (const tl of this.agents.values()) r += tl.rev;
    return r;
  }

  get atEnd(): boolean {
    return this.vt >= this.total;
  }

  /** The roster as of the current time. Agents seen in events but missing from it get a plain profile. */
  get roster(): AgentProfile[] {
    const known = new Set(this.rosterAt.map((a) => a.id));
    const extra = this.order
      .filter((id) => !known.has(id))
      .map((id) => ({ ...DEFAULT_PROFILE, id, name: id === DEFAULT_AGENT ? DEFAULT_PROFILE.name : id }));
    return [...this.rosterAt, ...extra];
  }

  get consults(): Consult[] {
    return this.consultsAt;
  }

  /** The agent's own timeline (created empty for an agent with no events yet). */
  agent(id: string): Timeline {
    let tl = this.agents.get(id);
    if (!tl) {
      tl = new Timeline();
      this.agents.set(id, tl);
      this.order.push(id);
    }
    return tl;
  }

  /** The agent's timeline if it has one, else an empty one, without adding the agent. */
  peek(id: string): Timeline {
    return this.agents.get(id) ?? EMPTY;
  }

  agentIds(): string[] {
    return [...this.order];
  }

  load(list: AgentEvent[]): void {
    this.events = normalizeTimes(list);
    this.agents.clear();
    this.order = [];
    const per = new Map<string, AgentEvent[]>();
    this.ws = this.events.filter(isWorkspaceEvent);
    for (const ev of this.events) {
      if (isWorkspaceEvent(ev)) continue;
      const id = agentOf(ev);
      if (!per.has(id)) per.set(id, []);
      per.get(id)?.push(ev);
    }
    for (const [id, evs] of per) this.agent(id).load(evs);
    this.vt = 0;
    this.own++;
    this.refresh();
  }

  clear(): void {
    this.load([]);
  }

  /** Appends a live event. Events already seen (by `seq`) are ignored. */
  append(ev: AgentEvent): boolean {
    const lastSeq = this.events.at(-1)?.seq;
    if (typeof ev.seq === "number" && typeof lastSeq === "number" && ev.seq <= lastSeq) return false;
    const stamped = typeof ev._t === "number" ? ev : { ...ev, _t: this.total };
    this.events.push(stamped);
    if (isWorkspaceEvent(stamped)) this.ws.push(stamped);
    else this.agent(agentOf(stamped)).append(stamped);
    this.seek(this.total);
    return true;
  }

  seek(t: number): boolean {
    const before = this.rev;
    this.vt = Math.max(0, Math.min(this.total, t));
    for (const tl of this.agents.values()) tl.seek(this.vt);
    this.refresh();
    return this.rev !== before;
  }

  advance(dt: number): boolean {
    return this.seek(this.vt + dt);
  }

  /** Every agent's chat, merged in time order: one shared thread. Turns taken to answer a consult nest under it. */
  thread(): ThreadItem[] {
    const rev = this.rev;
    if (this.threadCache?.rev === rev) return this.threadCache.items;
    const items: ThreadItem[] = [];
    // requests to you stay in the main thread, or nobody could answer them
    for (const id of this.order)
      for (const item of this.agent(id).state.chat)
        if (!item.thread || item.kind === "control") items.push({ agent: id, item });
    items.sort((a, b) => a.item.t - b.item.t);
    this.threadCache = { rev, items };
    return items;
  }

  /** Rebuilds roster and consults as of `vt` from workspace events. */
  private refresh(): void {
    let roster: AgentProfile[] | null = null;
    const consults = new Map<string, Consult>();
    for (const ev of this.ws) {
      if ((ev._t ?? 0) > this.vt) break;
      if (ev.subtype === "roster") roster = (ev as ArgusRoster).agents;
      else if (ev.subtype === "consult") {
        const c = ev as ArgusConsult;
        consults.set(c.id, {
          id: c.id,
          from: c.from,
          to: c.to,
          question: c.question,
          t: c._t ?? 0,
          depth: c.depth ?? 1,
          ...(c.tool_use_id ? { toolUseId: c.tool_use_id } : {}),
          status: "pending",
        });
      } else if (ev.subtype === "consult_reply") {
        const r = ev as ArgusConsultReply;
        const c = consults.get(r.id);
        if (c) {
          c.reply = { text: r.text, t: r._t ?? 0 };
          c.status = r.status ?? "replied";
        }
      }
    }
    const next = roster ?? [DEFAULT_PROFILE];
    const nextConsults = [...consults.values()];
    if (
      JSON.stringify(next) !== JSON.stringify(this.rosterAt) ||
      JSON.stringify(nextConsults) !== JSON.stringify(this.consultsAt)
    ) {
      this.rosterAt = next;
      this.consultsAt = nextConsults;
      this.own++;
    }
  }
}
