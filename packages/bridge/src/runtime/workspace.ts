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
  type ControlResponse,
  DEFAULT_AGENT,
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
import type { ToolkitStore } from "../toolkit.ts";
import { AgentRunner, type RunnerHistory } from "./agent.ts";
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
  /** the toolkit every agent's calls are drawn with; streamed as `argus/toolkit` */
  toolkit?: ToolkitStore;
};

const busyStates: SessionStatus[] = ["starting", "running", "requires_action"];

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
    if (e.type !== "argus") continue;
    if (e.subtype === "turn") {
      turns++;
      if (!firstText) firstText = String(e.text ?? "");
    }
    if (e.subtype === "control_request") controls = Math.max(controls, num(e.id, "c"));
    if (e.subtype === "queued") queued = Math.max(queued, num(e.id, "q"));
  }
  return {
    resume: { ...(sessionId ? { sessionId } : {}), fork: false, turns, firstText },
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
  private listeners = new Set<Listener>();
  private statusListeners = new Set<(s: SessionStatus) => void>();
  private runtime: Runtime;
  private base: BaseOptions;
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
    this.emitRoster();
    const runner = this.runners.get(id);
    let restartNeeded = false;
    if (runner && !runner.closed) {
      if (patch.model && patch.model !== cur.model) await runner.setModel(patch.model);
      if (patch.permissionMode && patch.permissionMode !== cur.permissionMode)
        await runner.setPermissionMode(patch.permissionMode);
      restartNeeded = ["name", "role", "instructions", "effort"].some(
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
    if (!this.agent(agent)) throw httpError(404, "No such agent in this session.");
    return { agent, ...this.runner(agent).send(text, priority, attachments) };
  }

  respond(controlId: string, response: ControlResponse): boolean {
    return this.owner(controlId)?.respond(controlId, response) ?? false;
  }

  cancelQueued(queueId: string): boolean {
    return this.owner(queueId)?.cancelQueued(queueId) ?? false;
  }

  /** Stops one agent's current turn, or every busy agent's. */
  async interrupt(agent?: string): Promise<void> {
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
    for (const r of this.runners.values()) r.close();
    this.setStatus("closed");
  }

  private owner(prefixedId: string): AgentRunner | undefined {
    return this.runners.get(prefixedId.split(".")[0] ?? "");
  }

  private runner(id: string): AgentRunner {
    let r = this.runners.get(id);
    if (r && !r.closed) return r;
    const profile = this.agent(id);
    if (!profile) throw httpError(404, "No such agent in this session.");
    const options: SessionOptions = {
      ...this.base,
      model: profile.model && profile.model !== "default" ? profile.model : this.base.model,
      permissionMode: profile.permissionMode ?? this.base.permissionMode,
      ...(profile.effort ? { effort: profile.effort } : {}),
      appendSystemPrompt: [this.base.appendSystemPrompt, identity(profile, this.roster)].filter(Boolean).join("\n\n"),
    };
    const hooks = this.hooksFor(() => this.runners.get(id));
    options.argus = hooks;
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
      this.runtime,
      options,
      (ev) => this.emit(ev, id),
      past,
      (ev) => this.broadcast(ev, id),
    );
    this.runners.set(id, r);
    this.emitToolkit(id);
    r.onStatus(() => this.refreshStatus());
    for (const fn of this.agentListeners) fn(id, r);
    return r;
  }

  /** What an agent's argus server can reach: its capabilities, and the toolkit store. */
  private hooksFor(runner: () => AgentRunner | undefined): ArgusHooks {
    const store = this.base.toolkit;
    return {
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
          entryRules: {
            icons: TOOLKIT_ICONS,
            kinds: TOOLKIT_KINDS,
            lanes: TOOLKIT_LANES,
            match: "exact tool name, mcp__<server>__* glob, or skill:<name>",
            templates: "text with {input.<path>} or {result.<path>} placeholders, at most 160 characters",
            links: "paths like result.url or input.file_path that hold URLs or file paths",
          },
        };
      },
      ...(store ? { saveToolkit: (entries: unknown, replace: boolean) => store.save(entries, { replace }) } : {}),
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
        .join("; ")}. The user addresses each of you directly.`,
    );
  if (a.instructions.trim()) parts.push(a.instructions.trim());
  return parts.join("\n");
}

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}
