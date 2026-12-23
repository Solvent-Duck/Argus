// A workspace (what the UI calls a session): a roster of dedicated agents sharing one work folder, one clock,
// one recording and one event stream. Each agent runs as its own runtime session, started the first time it is
// addressed. Every event an agent produces is tagged with its id; control and queue ids carry it as a prefix,
// so answers route back to the right agent.

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { McpServerConfig, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentEvent,
  type AgentProfile,
  type ArgusRoster,
  CONSULT_TOOL,
  type ConsultStatus,
  type ContentBlock,
  type ControlResponse,
  DEFAULT_AGENT,
  PRESETS,
  PROTOCOL_VERSION,
  type Priority,
  type SessionStatus,
  TOOLKIT_ICONS,
  TOOLKIT_KINDS,
  TOOLKIT_LANES,
  uncoveredTools,
} from "@argus/core";
import type { StoredAttachment } from "../attachments.ts";
import type { ArgusHooks } from "../mcp/argus-server.ts";
import type { PresetStore } from "../presets.ts";
import type { ToolkitStore } from "../toolkit.ts";
import { AgentRunner, type RunnerHistory } from "./agent.ts";
import { FileRegistry } from "./files.ts";
import { gitIdentity } from "./inbox.ts";
import { slugId } from "./library.ts";
import type { ResumeInfo, Runtime, SessionOptions } from "./types.ts";

export type Listener = (ev: AgentEvent) => void;

/** Per-session options shared by every agent; each agent's profile fills in model, mode, effort and identity. */
export type BaseOptions = Omit<SessionOptions, "model" | "permissionMode" | "effort" | "appendSystemPrompt"> & {
  permissionMode: PermissionMode;
  model?: string;
  /** system prompt text every agent gets (markers, visual tools) */
  appendSystemPrompt: string;
  /** in-process servers for one agent, given what they can reach in this session (a fresh argus server each) */
  serversFor?: (hooks: ArgusHooks) => Record<string, McpServerConfig>;
  /** set when the session works in a folder the user chose (it is `cwd`), rather than in its own work folder */
  folder?: string;
  /** the task it works on and the session that asked for it, when whoever started it said so */
  task?: string;
  parent?: string;
  /** the runtime for an agent that is not Claude (an ACP provider); undefined runs it on the workspace's own */
  runtimeFor?: (profile: AgentProfile) => Runtime | undefined;
  /** the toolkit every agent's calls are drawn with; streamed as `argus/toolkit` */
  toolkit?: ToolkitStore;
  /** the team's task presets; streamed as `argus/presets` */
  presets?: PresetStore;
  /** how many agents may work at once; messages to others wait for a free slot (consults don't) */
  maxBusy?: number;
};

export const DEFAULT_MAX_BUSY = 4;
/** How much of an earlier conversation is handed to an agent that cannot load it itself. */
const TRANSCRIPT_MAX = 12_000;

const busyStates: SessionStatus[] = ["starting", "running", "requires_action"];

/** A consult made while answering one is depth 2; deeper ones are refused. */
export const MAX_CONSULT_DEPTH = 2;
/** Consults an agent may make in one turn. */
export const MAX_CONSULTS_PER_TURN = 3;

type ConsultEnd = Exclude<ConsultStatus, "pending">;
interface OpenConsult {
  from: string;
  to: string;
  depth: number;
  finish: (text: string, status: ConsultEnd) => void;
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "");

/** A recording a workspace continues: its events, and whether this is a fork (a new session) or a resume. */
export interface History {
  events: AgentEvent[];
  from: string;
  fork: boolean;
  /** a fork's work folder: its original's */
  work?: string;
}

/** The roster as of the end of a recording, or the default agent for recordings without one. */
export function rosterOf(events: AgentEvent[]): AgentProfile[] {
  let roster: AgentProfile[] | null = null;
  for (const ev of events) if (ev.type === "argus" && ev.subtype === "roster") roster = (ev as ArgusRoster).agents;
  return roster?.length
    ? roster
    : [{ id: DEFAULT_AGENT, name: "Claude", role: "", instructions: "", color: "#2f56e0" }];
}

/** What one agent did in a recording: its SDK session, turns, first message, and how many ids it used. */
export function agentHistory(events: AgentEvent[], agent: string): { resume: ResumeInfo; runner: RunnerHistory } {
  const mine = events.filter((e) => (e.agent ?? DEFAULT_AGENT) === agent);
  let sessionId: string | undefined;
  let turns = 0;
  let firstText = "";
  const said: string[] = [];
  let controls = 0;
  let queued = 0;
  const num = (id: unknown, tag: string) =>
    Number(
      String(id ?? "")
        .split(".")
        .pop()
        ?.replace(tag, ""),
    ) || 0;
  for (const e of mine) {
    if (e.type === "system" && e.subtype === "init" && typeof e.session_id === "string") sessionId = e.session_id;
    if (e.type === "result" && typeof e.result === "string" && e.result) said.push(`You: ${e.result}`);
    if (e.type !== "argus") continue;
    if (e.subtype === "turn") {
      said.push(`User: ${String(e.text ?? "")}`);
      turns++;
      if (!firstText) firstText = String(e.text ?? "");
    }
    if (e.subtype === "control_request") controls = Math.max(controls, num(e.id, "c"));
    if (e.subtype === "queued") queued = Math.max(queued, num(e.id, "q"));
  }
  return {
    // the end of the conversation matters most, so that is what is kept of a long one
    resume: {
      ...(sessionId ? { sessionId } : {}),
      fork: false,
      turns,
      firstText,
      transcript: said.join("\n\n").slice(-TRANSCRIPT_MAX),
    },
    runner: { turns, controls, queued },
  };
}

export class Workspace {
  readonly id: string;
  readonly file: string;
  start = Date.now();
  readonly events: AgentEvent[] = [];
  status: SessionStatus = "starting";
  private seq = 0;
  private roster: AgentProfile[];
  private runners = new Map<string, AgentRunner>();
  /** consults waiting for an answer, by id */
  private open = new Map<string, OpenConsult>();
  private consultSeq = 0;
  /** consults made per agent turn (`agent:turn`), for the per-turn limit */
  private consultsInTurn = new Map<string, number>();
  /** consult_agent calls already tied to a consult */
  private claimedCalls = new Set<string>();
  /** how long a consult waits for its answer */
  consultTimeoutMs = 5 * 60_000;
  /** who read and wrote what in the shared folder */
  private files: FileRegistry;
  /** notes agents shared with post_note, and how many of them each agent has read */
  private notes: { id: string; from: string; text: string }[] = [];
  private notesRead = new Map<string, number>();
  /** messages waiting for a free slot (more than `maxBusy` agents would be working) */
  private held: { id: string; agent: string; text: string; priority: Priority; attachments: StoredAttachment[] }[] = [];
  private heldSeq = 0;
  /** what each agent has spent (USD), and the SDK's running total it was last told, to add up across restarts */
  private spent = new Map<string, number>();
  private lastCost = new Map<string, number>();
  /** agents told they are out of budget, until it is raised */
  private overBudget = new Set<string>();
  private listeners = new Set<Listener>();
  private statusListeners = new Set<(s: SessionStatus) => void>();
  private runtime: Runtime;
  private base: BaseOptions;
  /** the branch the chosen folder was last seen on */
  private branch = "";
  private agentListeners = new Set<(agent: string, runner: AgentRunner) => void>();
  /** the recording this workspace continues, when it was resumed or forked */
  private history: History | undefined;

  /**
   * A new workspace, or one that continues a recording (`history`): resuming appends to the same file, a fork
   * writes the recording's events into a new one first. Either way the clock, seq and ids carry on from it, and
   * each agent resumes its SDK session when it is next addressed.
   */
  constructor(
    id: string,
    runsDir: string,
    runtime: Runtime,
    base: BaseOptions,
    roster: AgentProfile[],
    history?: History,
  ) {
    if (!roster.length) throw new Error("A workspace needs at least one agent.");
    this.id = id;
    this.runtime = runtime;
    this.base = base;
    this.files = new FileRegistry(base.cwd);
    this.history = history;
    this.roster = roster.map((a) => ({ ...a }));
    mkdirSync(runsDir, { recursive: true });
    mkdirSync(base.cwd, { recursive: true });
    this.file = join(runsDir, `${id}.jsonl`);
    if (history) {
      // nothing runs until the user writes again
      this.status = "idle";
      const evs = history.events;
      const lastT = Math.max(0, ...evs.map((e) => e._t ?? 0));
      this.seq = Math.max(0, ...evs.map((e) => e.seq ?? 0));
      // a second's gap marks where the earlier session stopped
      this.start = Date.now() - lastT - 1000;
      this.events.push(...evs);
      // what the earlier session did still counts: files read and written, notes shared, money spent
      for (const e of evs) {
        this.files.observe(e);
        if (e.type === "argus" && e.subtype === "note" && e.agent)
          this.notes.push({ id: String(e.id), from: e.agent, text: String(e.text) });
        if (e.type === "result" && e.agent) this.charge(e.agent, e);
        if (e.type === "argus" && e.subtype === "queued" && e.reason === "capacity")
          this.heldSeq = Math.max(this.heldSeq, Number(String(e.id).split(".h")[1]) || 0);
      }
      if (history.fork) writeFileSync(this.file, evs.map((e) => `${JSON.stringify(e)}\n`).join(""));
      this.emit(
        {
          type: "argus",
          subtype: "resumed",
          from: history.from,
          fork: history.fork,
          ...(history.work ? { work: history.work } : {}),
        },
        // on the lead's thread, so it shows once and adds no agent of its own
        this.lead,
      );
    } else {
      writeFileSync(this.file, "");
      this.emit({
        type: "argus",
        subtype: "header",
        version: PROTOCOL_VERSION,
        session: id,
        created: new Date().toISOString(),
        runtime: runtime.name,
        // a session working in a folder of the user's says where, so the fleet groups it with that repository
        ...(base.folder ? { cwd: base.folder, ...this.at(base.folder) } : {}),
        ...(base.task ? { task: base.task } : {}),
        ...(base.parent ? { parent: base.parent } : {}),
      });
    }
    this.emitRoster();
    if (base.toolkit) {
      const off = base.toolkit.onChange(() => {
        if (this.closed) return;
        for (const [id, r] of this.runners) if (!r.closed) this.emitToolkit(id);
      });
      this.onStatus((s) => s === "closed" && off());
    }
    if (base.presets) {
      const off = base.presets.onChange(() => {
        if (this.closed) return;
        for (const [id, r] of this.runners) if (!r.closed) this.emitPresets(id);
      });
      this.onStatus((s) => s === "closed" && off());
    }
  }

  /** Each agent's deliverables may use the team's presets, so each agent's stream carries them. */
  private emitPresets(agent: string): void {
    const store = this.base.presets;
    if (store) this.emit({ type: "argus", subtype: "presets", presets: store.presets, files: store.files }, agent);
  }

  /** Each agent's canvas draws with the toolkit, so each agent's stream carries it. */
  private emitToolkit(agent: string): void {
    const store = this.base.toolkit;
    if (store) this.emit({ type: "argus", subtype: "toolkit", entries: store.entries, files: store.files }, agent);
  }

  // ---------- events ----------

  onEvent(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onStatus(fn: (s: SessionStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  /** Called when an agent's runner starts, so side processes (stance scoring) can attach to it. */
  onAgentStart(fn: (agent: string, runner: AgentRunner) => void): () => void {
    this.agentListeners.add(fn);
    return () => this.agentListeners.delete(fn);
  }

  /** Stamps on the workspace clock, tags with the agent, records and broadcasts. */
  emit(ev: AgentEvent, agent?: string): void {
    const stamped = { ...ev, ...(agent ? { agent } : {}), _t: Date.now() - this.start, seq: ++this.seq } as AgentEvent;
    this.events.push(stamped);
    this.files.observe(stamped);
    appendFileSync(this.file, `${JSON.stringify(stamped)}\n`);
    for (const fn of this.listeners) fn(stamped);
  }

  /** Sends an event to open pages without recording it or giving it a seq (the answer as it types). */
  broadcast(ev: AgentEvent, agent?: string): void {
    const tagged = { ...ev, ...(agent ? { agent } : {}), _t: Date.now() - this.start } as AgentEvent;
    for (const fn of this.listeners) fn(tagged);
  }

  // ---------- roster ----------

  agents(): AgentProfile[] {
    return this.roster.map((a) => ({ ...a }));
  }

  agent(id: string): AgentProfile | undefined {
    return this.roster.find((a) => a.id === id);
  }

  /** The agent messages go to when none is named: the first in the roster. */
  get lead(): string {
    return this.roster[0]?.id ?? "";
  }

  addAgent(profile: Omit<AgentProfile, "id"> & { id?: string }): AgentProfile {
    if (this.closed) throw httpError(409, "This session has ended.");
    if (this.roster.length >= 8) throw httpError(400, "A session can have at most 8 agents.");
    const id =
      profile.id && !this.agent(profile.id)
        ? profile.id
        : slugId(
            profile.name,
            this.roster.map((a) => a.id),
          );
    const agent = { ...profile, id };
    this.roster.push(agent);
    this.emitRoster();
    return { ...agent };
  }

  /**
   * Updates an agent. Model and permission mode apply to a running agent right away; name, role and
   * instructions apply when its runner next starts (identity is part of the system prompt).
   */
  async updateAgent(
    id: string,
    patch: Partial<Omit<AgentProfile, "id">>,
  ): Promise<{ agent: AgentProfile; restartNeeded: boolean }> {
    const i = this.roster.findIndex((a) => a.id === id);
    const cur = this.roster[i];
    if (!cur) throw httpError(404, "No such agent in this session.");
    const next = { ...cur, ...patch, id };
    this.roster[i] = next;
    // a new budget is checked afresh at the end of the agent's next turn
    if ("budgetUsd" in patch) this.overBudget.delete(id);
    this.emitRoster();
    const runner = this.runners.get(id);
    let restartNeeded = false;
    if (runner && !runner.closed) {
      if (patch.model && patch.model !== cur.model) await runner.setModel(patch.model);
      if (patch.permissionMode && patch.permissionMode !== cur.permissionMode)
        await runner.setPermissionMode(patch.permissionMode);
      restartNeeded = ["name", "role", "instructions", "effort", "provider"].some(
        (k) => k in patch && patch[k as keyof typeof patch] !== cur[k as keyof AgentProfile],
      );
    }
    return { agent: { ...next }, restartNeeded };
  }

  removeAgent(id: string): void {
    if (!this.agent(id)) throw httpError(404, "No such agent in this session.");
    if (this.roster.length === 1) throw httpError(400, "A session needs at least one agent.");
    this.runners.get(id)?.close();
    this.runners.delete(id);
    for (const c of [...this.open.values()])
      if (c.to === id) c.finish("They were removed from the session before answering.", "failed");
    this.held = this.held.filter((h) => h.agent !== id);
    this.roster = this.roster.filter((a) => a.id !== id);
    this.emitRoster();
    this.refreshStatus();
  }

  private emitRoster(): void {
    this.emit({ type: "argus", subtype: "roster", agents: this.agents() });
  }

  // ---------- messages and controls ----------

  /** Sends a turn to an agent (the lead by default), starting its runner if needed. */
  send(
    text: string,
    priority: Priority = "next",
    attachments: StoredAttachment[] = [],
    agent = this.lead,
  ): { agent: string } & ({ turn: number } | { queued: string }) {
    if (this.closed) throw httpError(409, "This session has ended. Start a new one.");
    const profile = this.agent(agent);
    if (!profile) throw httpError(404, "No such agent in this session.");
    if (this.isOverBudget(agent))
      throw httpError(
        409,
        `${profile.name} has spent its $${(profile.budgetUsd ?? 0).toFixed(2)} budget. Raise it on ${profile.name}'s card to keep going.`,
      );
    const r = this.runner(agent);
    if (!r.working && this.busyCount() >= this.maxBusy)
      return { agent, queued: this.hold(agent, text, priority, attachments) };
    return { agent, ...r.send(text, priority, attachments) };
  }

  get maxBusy(): number {
    return Math.max(1, this.base.maxBusy ?? DEFAULT_MAX_BUSY);
  }

  /** Agents with a turn in progress. */
  private busyCount(): number {
    let n = 0;
    for (const r of this.runners.values()) if (!r.closed && r.working) n++;
    return n;
  }

  /** Holds a message until fewer than `maxBusy` agents are working; shown as queued, waiting for a free slot. */
  private hold(agent: string, text: string, priority: Priority, attachments: StoredAttachment[]): string {
    const id = `${agent}.h${++this.heldSeq}`;
    const item = { id, agent, text, priority, attachments };
    if (priority === "now") this.held.unshift(item);
    else this.held.push(item);
    const refs = attachments.map(({ file, ...ref }) => ref);
    this.emit(
      { type: "argus", subtype: "queued", id, text, reason: "capacity", ...(refs.length ? { attachments: refs } : {}) },
      agent,
    );
    return id;
  }

  /** Sends held messages, oldest first, while there are free slots and their agents are idle. */
  private release(): void {
    for (const h of [...this.held]) {
      if (this.busyCount() >= this.maxBusy) return;
      const r = this.runners.get(h.agent);
      if (!r || r.closed || r.working) continue;
      this.held.splice(this.held.indexOf(h), 1);
      r.send(h.text, h.priority, h.attachments, undefined, h.id);
    }
  }

  private isOverBudget(agent: string): boolean {
    const budget = this.agent(agent)?.budgetUsd;
    return !!budget && budget > 0 && (this.spent.get(agent) ?? 0) >= budget;
  }

  /** What an agent spent this turn, from its result's running total (which starts again when its runner does). */
  private charge(agent: string, result: AgentEvent): void {
    const total = (result as { total_cost_usd?: unknown }).total_cost_usd;
    if (typeof total !== "number" || !Number.isFinite(total)) return;
    const last = this.lastCost.get(agent) ?? 0;
    this.spent.set(agent, (this.spent.get(agent) ?? 0) + (total >= last ? total - last : total));
    this.lastCost.set(agent, total);
  }

  /** An agent's turn ended: count what it spent, and stop it taking new work if that used up its budget. */
  private afterTurn(agent: string, result: AgentEvent): void {
    this.charge(agent, result);
    // a branch switched during the turn shows on the fleet once the turn ends
    if (this.base.folder) {
      const branch = gitIdentity(this.base.folder).branch ?? "";
      if (branch !== this.branch) {
        this.branch = branch;
        this.emit({ type: "argus", subtype: "meta", branch }, this.lead);
      }
    }
    if (this.isOverBudget(agent) && !this.overBudget.has(agent)) {
      this.overBudget.add(agent);
      this.runners.get(agent)?.cancelAllQueued();
      for (const h of this.held.filter((x) => x.agent === agent)) this.cancelQueued(h.id);
      this.emit(
        {
          type: "argus",
          subtype: "budget",
          spentUsd: this.spent.get(agent) ?? 0,
          budgetUsd: this.agent(agent)?.budgetUsd ?? 0,
        },
        agent,
      );
    }
    // after the runner sends its own next queued message, so the count is right
    queueMicrotask(() => this.release());
  }

  // ---------- notes ----------

  postNote(from: string, text: string): string {
    const id = `${from}.n${this.notes.length + 1}`;
    this.notes.push({ id, from, text });
    this.emit({ type: "argus", subtype: "note", id, text }, from);
    const others = this.roster.length - 1;
    return `Shared with ${others} teammate${others === 1 ? "" : "s"}. They see it when they read their notes.`;
  }

  /** The notes teammates posted since `agent` last read them. */
  readNotes(agent: string): string {
    const from = this.notesRead.get(agent) ?? 0;
    this.notesRead.set(agent, this.notes.length);
    const fresh = this.notes.slice(from).filter((n) => n.from !== agent);
    if (!fresh.length) return "No new notes from your teammates.";
    return fresh.map((n) => `From ${this.agent(n.from)?.name ?? n.from}:\n${n.text}`).join("\n\n");
  }

  respond(controlId: string, response: ControlResponse): boolean {
    return this.owner(controlId)?.respond(controlId, response) ?? false;
  }

  cancelQueued(queueId: string): boolean {
    const i = this.held.findIndex((h) => h.id === queueId);
    if (i >= 0) {
      const [h] = this.held.splice(i, 1);
      if (h) this.emit({ type: "argus", subtype: "dequeued", id: queueId }, h.agent);
      return true;
    }
    return this.owner(queueId)?.cancelQueued(queueId) ?? false;
  }

  /** Stops one agent's current turn, or every busy agent's. */
  async interrupt(agent?: string): Promise<void> {
    // an agent stopped while waiting on a teammate stops waiting, and the teammate stops working on it
    for (const [id, c] of [...this.open])
      if (!agent || c.from === agent) {
        this.runners.get(c.to)?.withdraw(id);
        c.finish("The question was withdrawn: the asking agent was stopped.", "cancelled");
      }
    const targets = agent ? [this.runners.get(agent)] : [...this.runners.values()];
    await Promise.all(targets.map((r) => (r && busyStates.includes(r.status) ? r.interrupt() : undefined)));
  }

  /** Stops a sub-agent or background task of an agent (the lead by default). */
  async stopTask(taskId: string, agent = this.lead): Promise<void> {
    const r = this.runners.get(agent);
    if (!r || r.closed) throw httpError(409, "That agent is not running.");
    await r.stopTask(taskId);
  }

  async setPermissionMode(mode: PermissionMode, agent = this.lead): Promise<void> {
    await this.updateAgent(agent, { permissionMode: mode });
    // a runner not started yet still records the change, so the UI shows it
    if (!this.runners.get(agent)) this.emit({ type: "argus", subtype: "settings", permissionMode: mode }, agent);
  }

  async setModel(model: string, agent = this.lead): Promise<void> {
    await this.updateAgent(agent, { model });
    if (!this.runners.get(agent)) this.emit({ type: "argus", subtype: "settings", model }, agent);
  }

  supportedModels(agent = this.lead) {
    return this.runner(agent).supportedModels();
  }

  /** The runner behind an agent, if it has started. */
  runnerOf(agent: string): AgentRunner | undefined {
    return this.runners.get(agent);
  }

  get closed(): boolean {
    return this.status === "closed";
  }

  close(): void {
    if (this.closed) return;
    for (const c of [...this.open.values()]) c.finish("The session was closed.", "cancelled");
    for (const r of this.runners.values()) r.close();
    this.setStatus("closed");
  }

  // ---------- consults ----------

  /**
   * `from` asks a teammate (`ask`: a name or id) a question and waits for the answer: a turn sent to the
   * teammate with `thread` set to the consult's id, queued behind its current turn if it is busy. Refused, with a
   * reason the asking agent can act on, when it would deadlock, nest too deep or exceed the per-turn limit.
   */
  async consult(
    from: string,
    ask: string,
    question: string,
    signal?: AbortSignal,
  ): Promise<{ text: string; status: ConsultEnd }> {
    const to = this.roster.find((a) => norm(a.id) === norm(ask) || norm(a.name) === norm(ask))?.id;
    const names = this.roster
      .filter((a) => a.id !== from)
      .map((a) => a.name)
      .join(", ");
    if (!to) throw new Error(`There is no teammate called "${ask}". Your teammates: ${names || "none"}.`);
    if (to === from) throw new Error("That is you. Ask a teammate instead.");
    const toName = this.agent(to)?.name ?? to;
    if (this.isOverBudget(to)) throw new Error(`${toName} has spent its budget and can't take questions now.`);

    // a consult made while answering one goes one level deeper
    let depth = 1;
    for (const c of this.open.values()) if (c.to === from) depth = Math.max(depth, c.depth + 1);
    if (depth > MAX_CONSULT_DEPTH)
      throw new Error(
        "You are answering a teammate's question already and can't pass it further on. Answer with what you know.",
      );
    // deadlock: the teammate is (perhaps through others) waiting on this agent
    const seen = new Set<string>();
    const waiting = [to];
    while (waiting.length) {
      const cur = waiting.pop() as string;
      if (cur === from)
        throw new Error(`${toName} is waiting on an answer from you, so they can't answer you now. Answer them first.`);
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const c of this.open.values()) if (c.from === cur) waiting.push(c.to);
    }
    const asker = this.runner(from);
    const turnKey = `${from}:${asker.turn}`;
    const made = this.consultsInTurn.get(turnKey) ?? 0;
    if (made >= MAX_CONSULTS_PER_TURN)
      throw new Error(`You have asked teammates ${made} times this turn, the most allowed. Finish with what you have.`);
    this.consultsInTurn.set(turnKey, made + 1);

    const id = `${from}.k${++this.consultSeq}`;
    const toolUseId = this.consultCall(from);
    this.emit({
      type: "argus",
      subtype: "consult",
      id,
      from,
      to,
      question,
      depth,
      ...(toolUseId ? { tool_use_id: toolUseId } : {}),
    });
    const fromName = this.agent(from)?.name ?? from;
    const message = `${fromName}, your teammate, asks you:\n\n${question}\n\nAnswer ${fromName} directly; your reply goes back to them.`;

    return new Promise((resolve) => {
      const finish = (text: string, status: ConsultEnd) => {
        if (!this.open.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.emit({ type: "argus", subtype: "consult_reply", id, from: to, text, status });
        resolve({ text, status });
      };
      const timer = setTimeout(() => {
        this.runners.get(to)?.withdraw(id);
        finish(`${toName} did not answer in time.`, "timeout");
      }, this.consultTimeoutMs);
      const onAbort = () => {
        this.runners.get(to)?.withdraw(id);
        finish("The question was withdrawn.", "cancelled");
      };
      this.open.set(id, { from, to, depth, finish });
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        this.runner(to).send(message, "next", [], id);
      } catch (err) {
        finish((err as Error).message, "failed");
      }
    });
  }

  /** The asking agent's latest consult_agent call not yet tied to a consult: the call reaches the stream first. */
  private consultCall(agent: string): string | undefined {
    for (let i = this.events.length - 1, n = 0; i >= 0 && n < 400; i--, n++) {
      const ev = this.events[i] as AgentEvent & { message?: { content?: unknown } };
      if (ev.agent !== agent || ev.type !== "assistant" || !Array.isArray(ev.message?.content)) continue;
      for (const b of ev.message.content as ContentBlock[])
        if (b.type === "tool_use" && b.name === CONSULT_TOOL && !this.claimedCalls.has(String(b.id))) {
          this.claimedCalls.add(String(b.id));
          return String(b.id);
        }
    }
    return undefined;
  }

  /** A turn that answered a consult ended: its result is the answer. */
  private answered(thread: string | null, result: AgentEvent): void {
    const c = thread ? this.open.get(thread) : undefined;
    if (!c) return;
    const r = result as { is_error?: boolean; result?: unknown };
    const text = typeof r.result === "string" ? r.result.trim() : "";
    if (r.is_error) c.finish(text || "They stopped before answering.", "failed");
    else c.finish(text || "(They finished without saying anything.)", "replied");
  }

  /** The repository and branch of the folder the session works in, remembering the branch. */
  private at(folder: string): { repo?: string; branch?: string } {
    const id = gitIdentity(folder);
    this.branch = id.branch ?? "";
    return id;
  }

  private owner(prefixedId: string): AgentRunner | undefined {
    return this.runners.get(prefixedId.split(".")[0] ?? "");
  }

  private runner(id: string): AgentRunner {
    let r = this.runners.get(id);
    if (r && !r.closed) return r;
    const profile = this.agent(id);
    if (!profile) throw httpError(404, "No such agent in this session.");
    // an agent on another provider: the bridge's default model is Claude's, and means nothing to it
    const elsewhere = this.base.runtimeFor?.(profile);
    const options: SessionOptions = {
      ...this.base,
      model: profile.model && profile.model !== "default" ? profile.model : elsewhere ? undefined : this.base.model,
      permissionMode: profile.permissionMode ?? this.base.permissionMode,
      ...(profile.effort ? { effort: profile.effort } : {}),
      appendSystemPrompt: [this.base.appendSystemPrompt, identity(profile, this.roster)].filter(Boolean).join("\n\n"),
    };
    const hooks = this.hooksFor(id, () => this.runners.get(id));
    options.argus = hooks;
    options.argusSession = this.id;
    // a write over a teammate's newer change is refused, whatever the permission mode
    options.preToolUse = (tool, input) => {
      const stale = this.files.check(id, tool, input, (a) => this.agent(a)?.name ?? a);
      if (!stale) return null;
      this.emit(
        {
          type: "argus",
          subtype: "conflict",
          file: stale.file,
          other: this.agent(stale.other)?.name ?? stale.other,
          kind: "stale_write",
        },
        id,
      );
      return stale.message;
    };
    if (this.base.serversFor) options.mcpServers = { ...this.base.mcpServers, ...this.base.serversFor(hooks) };
    // an agent of a resumed or forked session picks up its SDK session, once; a restart later starts fresh
    let past: RunnerHistory | undefined;
    if (this.history && !r) {
      const h = agentHistory(this.history.events, id);
      past = h.runner;
      if (h.resume.sessionId || h.resume.turns) options.resume = { ...h.resume, fork: this.history.fork };
    }
    r = new AgentRunner(
      id,
      elsewhere ?? this.runtime,
      options,
      (ev) => this.emit(ev, id),
      past,
      (ev) => this.broadcast(ev, id),
    );
    this.runners.set(id, r);
    this.emitToolkit(id);
    this.emitPresets(id);
    r.onStatus(() => this.refreshStatus());
    r.onResult((thread, result) => {
      this.answered(thread, result);
      this.afterTurn(id, result);
    });
    for (const fn of this.agentListeners) fn(id, r);
    return r;
  }

  /**
   * What an agent's argus server can reach: its capabilities, the toolkit store, and (in a team) its teammates.
   * An agent that starts alone gets no consult tool; one added later starts with it.
   */
  private hooksFor(agent: string, runner: () => AgentRunner | undefined): ArgusHooks {
    const store = this.base.toolkit;
    const presets = this.base.presets;
    return {
      ...(this.roster.length > 1
        ? {
            consult: async (ask: string, question: string, signal?: AbortSignal) => {
              const r = await this.consult(agent, ask, question, signal);
              return { text: r.text, ok: r.status === "replied" };
            },
            postNote: (text: string) => this.postNote(agent, text),
            readNotes: () => this.readNotes(agent),
          }
        : {}),
      capabilities: async () => {
        const { init, live } = (await runner()?.capabilities()) ?? { init: null, live: null };
        const entries = store?.entries ?? [];
        const tools = init?.tools ?? [];
        const skills = init?.skills ?? [];
        const mcpTools = live
          ? live.mcpServers.flatMap((s) => (s.tools ?? []).map((t) => `mcp__${s.name}__${t.name}`))
          : [];
        return {
          model: init?.model,
          permissionMode: init?.permissionMode,
          mcpServers: live?.mcpServers ?? init?.mcp_servers ?? [],
          skills,
          commands: live?.commands ?? (init?.slash_commands ?? []).map((name) => ({ name })),
          agents: live?.agents ?? (init?.agents ?? []).map((name) => ({ name })),
          plugins: init?.plugins ?? [],
          builtInTools: tools.filter((t) => !t.startsWith("mcp__")),
          toolkit: { entries, files: store?.files ?? [], saveTo: store?.userFile },
          uncovered: uncoveredTools({ tools: [...new Set([...tools, ...mcpTools])], skills }, entries),
          presets: {
            builtIn: PRESETS.map((p) => ({ id: p.id, title: p.title, use: p.use })),
            team: presets?.presets ?? [],
            files: presets?.files ?? [],
            saveTo: presets?.userFile,
            rules:
              "a preset: id, title, use (when to pick it), outline (2-12 steps), bottomLine (what it should say), verdict (true when the task ends in go / hold / no-go), panels (1-6, exactly one lead: present_view with an example {intent, fields, rows} and the mark it must draw as, or present_entities / present_findings / present_message / present_callout with fill), tips (up to 4). Reusing a built-in id replaces it for the team.",
          },
          entryRules: {
            icons: TOOLKIT_ICONS,
            kinds: TOOLKIT_KINDS,
            lanes: TOOLKIT_LANES,
            match: "exact tool name, mcp__<server>__* glob, or skill:<name>",
            templates: "text with {input.<path>} or {result.<path>} placeholders, at most 160 characters",
            links: "paths like result.url or input.file_path that hold URLs or file paths",
            produces:
              "optional: what the call's result is on the Board. object message (to, subject, ask, body, status), entities (a list: items path, item.name, item.fit…), findings (items path, item.severity, item.statement) or view (rows path, intent, fields each with a value path like item.revenue). Paths start input., result. or, per list item, item.",
          },
        };
      },
      ...(store ? { saveToolkit: (entries: unknown, replace: boolean) => store.save(entries, { replace }) } : {}),
      ...(presets
        ? {
            presets: () => presets.presets,
            savePresets: (list: unknown, replace: boolean) => presets.save(list, { replace }),
          }
        : {}),
    };
  }

  /** The workspace is waiting on you if any agent is, working if any agent is, else idle. */
  private refreshStatus(): void {
    if (this.closed) return;
    const states = [...this.runners.values()].map((r) => r.status);
    this.setStatus(
      states.includes("requires_action")
        ? "requires_action"
        : states.some((s) => s === "running" || s === "starting")
          ? "running"
          : "idle",
    );
  }

  private setStatus(s: SessionStatus): void {
    if (this.status === s) return;
    this.status = s;
    for (const fn of this.statusListeners) fn(s);
  }
}

/** Who an agent is, for its system prompt. Single-agent sessions with no role or instructions add nothing. */
export function identity(a: AgentProfile, roster: AgentProfile[]): string {
  const parts: string[] = [];
  if (roster.length > 1 || a.role || a.instructions)
    parts.push(`You are ${a.name}${a.role ? `, ${a.role.charAt(0).toLowerCase()}${a.role.slice(1)}` : ""}.`);
  if (roster.length > 1)
    parts.push(
      `You work in a team. The others: ${roster
        .filter((x) => x.id !== a.id)
        .map((x) => `${x.name}${x.role ? ` (${x.role})` : ""}`)
        .join(
          "; ",
        )}. The user addresses each of you directly. To ask a teammate something, call consult_agent with their name and a self-contained question; their answer comes back as the result. Ask when their role fits the question better than yours, not for work you can do yourself.`,
    );
  if (a.instructions.trim()) parts.push(a.instructions.trim());
  return parts.join("\n");
}

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}
