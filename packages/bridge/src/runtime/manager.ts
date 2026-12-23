// Owns live sessions (workspaces of agents) and the agent library. Any number can be working at once. One is
// "active": the one last started or reopened, which a page with no session of its own follows.

import { appendFileSync, existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { EffortLevel, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentEvent,
  type AgentProfile,
  type ArgusSessionState,
  CLAIM_INSTRUCTIONS,
  CODING_INSTRUCTIONS,
  DEFAULT_PROFILE,
  type DocMark,
  docMarks,
  docName,
  docsOfCall,
  freshDocs,
  logDocs,
  OBJECT_INSTRUCTIONS,
  PRESET_IDS,
  type Preset,
  parseJsonl,
  RESEARCH_INSTRUCTIONS,
  TASK_INSTRUCTIONS,
  VISUAL_INSTRUCTIONS,
  VISUAL_KINDS,
  visualToolName,
} from "@argus/core";
import type { StoredAttachment } from "../attachments.ts";
import type { Config } from "../config.ts";
import { Distiller } from "../distill.ts";
import { ARGUS_READ_ONLY, ARGUS_SERVER, createArgusServer } from "../mcp/argus-server.ts";
import { PresetStore } from "../presets.ts";
import { StanceScorer } from "../stance.ts";
import { ToolkitStore } from "../toolkit.ts";
import { gitIdentity, Inbox, isWatched } from "./inbox.ts";
import { AgentLibrary, slugId } from "./library.ts";
import { Providers } from "./providers.ts";
import { listRecordings, type SessionSummary } from "./sessions.ts";
import type { Runtime } from "./types.ts";
import { type History, rosterOf, Workspace } from "./workspace.ts";

/** Per-session choices from the UI; anything unset falls back to the bridge's flags. */
export interface SessionSettings {
  model?: string;
  permissionMode?: PermissionMode;
  effort?: EffortLevel;
}

export const READ_ONLY_TOOLS = ["WebSearch", "WebFetch", "Read", "Grep", "Glob", "TodoWrite"];

/** Claude Code tools for coding, scheduling and its own apps: noise in a research run, and they crowd out search. */
export const OFF_TASK_TOOLS = [
  "Artifact",
  "ArtifactComments",
  "ArtifactData",
  "CronCreate",
  "CronDelete",
  "CronList",
  "DesignSync",
  "EnterWorktree",
  "ExitWorktree",
  "ListAgents",
  "LSP",
  "Monitor",
  "NotebookEdit",
  "PushNotification",
  "RemoteTrigger",
  "ReportFindings",
  "ScheduleWakeup",
  "SendMessage",
  "ShareOnboardingGuide",
  "Workflow",
];

/** The ones of those that are for working on code: back on in a session that works in a folder of the user's. */
export const CODING_TOOLS = ["EnterWorktree", "ExitWorktree", "LSP", "Monitor", "NotebookEdit"];

/** Which agents a new session starts with, and which one gets the first message. */
export interface StartOptions {
  /** library agent ids; the first is the lead. Omitted: one general agent */
  agents?: string[];
  /** or full profiles, e.g. library agents edited before the session started; the first is the lead */
  roster?: (Omit<AgentProfile, "id"> & { id?: string })[];
  /** which agent gets the first message (by its id in the roster); the first agent by default */
  to?: string;
  /** a folder for the agents to work in (an existing one, by full path); omitted: the session's own work folder */
  cwd?: string;
  /** the task it is for, and the session that asked for it: how the fleet groups it, and what it hangs under */
  task?: string;
  parent?: string;
  /** leave the session that is open on the page alone: this one is only in the fleet until someone goes to it */
  background?: boolean;
}

export class SessionManager {
  private sessions = new Map<string, Workspace>();
  private lifecycle = new Set<(ev: ArgusSessionState) => void>();
  private fleet = new Set<() => void>();
  /** the document each open session is typing, before the call that writes it is recorded */
  private drafts = new Map<string, DocMark>();
  active: Workspace | null = null;
  /** sessions started outside Argus, reported by their hooks; watched, never run from here */
  readonly inbox: Inbox;
  /** who an agent can run as: Claude, and the ACP providers */
  readonly providers: Providers;
  readonly library: AgentLibrary;
  /** how integration calls are drawn; shared by every session */
  readonly toolkit: ToolkitStore;
  readonly presets: PresetStore;
  private cfg: Config;
  private runtime: Runtime;

  constructor(cfg: Config, runtime: Runtime) {
    this.cfg = cfg;
    this.runtime = runtime;
    this.library = new AgentLibrary(join(cfg.argusHome, "agents.json"));
    this.toolkit = new ToolkitStore(cfg.toolkitFile, cfg.projectToolkit);
    this.presets = new PresetStore(cfg.presetsFile, cfg.projectPresets);
    this.providers = new Providers(cfg.runtime === "fake" ? null : join(cfg.argusHome, "acp.json"));
    this.inbox = new Inbox({ dir: cfg.inboxDir, runsDir: cfg.runsDir, onChange: () => this.fleetChanged() });
  }

  get runtimeName(): string {
    return this.runtime.name;
  }

  get(id: string): Workspace | undefined {
    return this.sessions.get(id);
  }

  /** The ids of every session open now: the active one and those working in the background. */
  openIds(): string[] {
    return [...this.sessions.values()].filter((s) => !s.closed).map((s) => s.id);
  }

  onLifecycle(fn: (ev: ArgusSessionState) => void): () => void {
    this.lifecycle.add(fn);
    return () => this.lifecycle.delete(fn);
  }

  /** Called when any session's summary may have changed: a watched one reported, or one here changed status. */
  onFleet(fn: () => void): () => void {
    this.fleet.add(fn);
    return () => this.fleet.delete(fn);
  }

  private fleetChanged(): void {
    for (const fn of this.fleet) fn();
  }

  /** Starts a session with its roster and first message. An idle active session is closed; a busy one works on. */
  create(
    prompt: string,
    settings: SessionSettings = {},
    attachments: StoredAttachment[] = [],
    start: StartOptions = {},
  ): Workspace {
    if (!start.background) this.takeOver();
    const roster = start.roster?.length ? this.inline(start.roster) : this.roster(start.agents);
    // the composer's settings apply to the agent being addressed
    const lead = (roster.find((a) => a.id === start.to) ?? roster[0]) as AgentProfile;
    Object.assign(lead, {
      ...(settings.model && settings.model !== "default" ? { model: settings.model } : {}),
      ...(settings.permissionMode ? { permissionMode: settings.permissionMode } : {}),
      ...(settings.effort ? { effort: settings.effort } : {}),
    });

    const id = this.uniqueId();
    const ws = this.open(id, roster, undefined, id, start.cwd, start);
    const to = start.to && ws.agent(start.to) ? start.to : ws.lead;
    ws.send(prompt, "next", attachments, to);
    console.log(`session ${id} (${roster.map((a) => a.name).join(", ")}): ${prompt}`);
    return ws;
  }

  // ---------- past sessions ----------

  /** Every recorded session, newest first, with whether it is open now. */
  list(): SessionSummary[] {
    return listRecordings(this.cfg.runsDir, this.inbox.summaries()).map((s) => {
      const open = this.sessions.get(s.id);
      if (!open || open.closed) return s;
      // what it was last doing is only true while it is doing it
      const { verb, ...rest } = s;
      const draft = this.drafts.get(s.id);
      return {
        ...rest,
        ...(draft ? { docs: [...(s.docs ?? []).filter((d) => docName(d) !== docName(draft)), draft] } : {}),
        open: true,
        status: open.status,
        ...(verb && open.status === "running" ? { verb } : {}),
      };
    });
  }

  /**
   * Picks a recorded session up where it left off: the same recording and work folder, each agent resuming its
   * SDK session when next addressed. A session still open is just made active again.
   */
  resume(id: string): Workspace {
    const open = this.sessions.get(id);
    if (open && !open.closed) {
      if (this.active !== open) {
        this.takeOver();
        this.active = open;
        this.announce({ type: "argus", subtype: "session", id, state: open.status });
      }
      return open;
    }
    const events = this.ours(id);
    this.takeOver();
    const ws = this.open(id, rosterOf(events), { events, from: id, fork: false }, id, this.folderOf(events));
    console.log(`session ${id} resumed`);
    return ws;
  }

  /** Starts a new session from a recorded one: its history copied, each agent forking its SDK session. */
  fork(id: string): Workspace {
    const live = this.sessions.get(id);
    if (live && (live.status === "running" || live.status === "requires_action"))
      throw Object.assign(new Error("That session is still working. Stop it first."), { status: 409 });
    const events = live ? [...live.events] : this.ours(id);
    // a fork runs in its original's work folder: the SDK finds the sessions it forks by folder
    const work = this.list().find((s) => s.id === id)?.work ?? id;
    this.takeOver();
    const next = this.uniqueId();
    const ws = this.open(next, rosterOf(events), { events, from: id, fork: true, work }, work, this.folderOf(events));
    console.log(`session ${next} forked from ${id}`);
    return ws;
  }

  /** Renames or tags a session; recorded as argus/meta so replays show it too. */
  setMeta(id: string, meta: { title?: string; tags?: string[] }): void {
    const ev = { type: "argus" as const, subtype: "meta" as const, ...meta };
    const live = this.sessions.get(id);
    // on the lead's thread: a session-level event that should add no agent of its own
    if (live && !live.closed) {
      live.emit(ev, live.lead);
      return;
    }
    const file = this.file(id);
    const events = this.recording(id);
    const last = events.at(-1);
    const agent = rosterOf(events)[0]?.id;
    const line = { ...ev, ...(agent ? { agent } : {}), _t: last?._t ?? 0, seq: (last?.seq ?? events.length) + 1 };
    appendFileSync(file, `${JSON.stringify(line)}\n`);
  }

  /** Deletes a session's recording and work folder. A session that is working must be stopped first. */
  delete(id: string): void {
    const live = this.sessions.get(id);
    if (live && (live.status === "running" || live.status === "requires_action"))
      throw Object.assign(new Error("That session is still working. Stop it first."), { status: 409 });
    const file = this.file(id);
    const all = listRecordings(this.cfg.runsDir);
    const folder = all.find((s) => s.id === id)?.work ?? id;
    live?.close();
    this.sessions.delete(id);
    this.inbox.forget(id);
    if (this.active === live) this.active = null;
    rmSync(file, { force: true });
    // the work folder goes too, unless another session (a fork, or its original) still runs in it
    if (!all.some((s) => s.id !== id && s.work === folder))
      rmSync(join(this.cfg.runsDir, "work", folder), { recursive: true, force: true });
    console.log(`session ${id} deleted`);
  }

  private file(id: string): string {
    if (!/^[\w.-]+$/.test(id) || id.includes("..")) throw Object.assign(new Error("No such session."), { status: 404 });
    const file = join(this.cfg.runsDir, `${id}.jsonl`);
    if (!existsSync(file) || !statSync(file).isFile())
      throw Object.assign(new Error("No such session."), { status: 404 });
    return file;
  }

  private recording(id: string): AgentEvent[] {
    const events = parseJsonl(readFileSync(this.file(id), "utf8"));
    if (!events.length) throw Object.assign(new Error("That recording is empty."), { status: 400 });
    return events;
  }

  /** A recording of a session Argus ran. One that was only watched has no agent here to pick up. */
  private ours(id: string): AgentEvent[] {
    const events = this.recording(id);
    if (isWatched(events))
      throw Object.assign(new Error("That session was started outside Argus, so it can only be watched."), {
        status: 400,
      });
    return events;
  }

  /** The runtime for an agent that is not Claude. Under the fake runtime every agent replays, whatever it names. */
  private runtimeFor(profile: AgentProfile): Runtime | undefined {
    const id = profile.provider;
    if (!id || id === "claude" || this.cfg.runtime === "fake") return undefined;
    const runtime = this.providers.runtime(id);
    if (!runtime)
      throw Object.assign(
        new Error(`Argus does not know the provider "${id}". Add its ACP command to ~/.argus/acp.json.`),
        { status: 400 },
      );
    return runtime;
  }

  /**
   * Makes room for another session to become the active one. A session that is working, or waiting on an answer,
   * carries on in the background (the fleet shows it, and it can be reopened); an idle one is closed, since its
   * agents would only sit there and it can be resumed from its recording.
   */
  private takeOver(): void {
    const prev = this.active;
    if (prev && prev.status !== "running" && prev.status !== "requires_action") prev.close();
  }

  /** Opens a workspace (new, resumed or forked) with the bridge's options, and makes it active. */
  /**
   * The folder a recorded session worked in, if the user chose one for it. Picking the session up again needs the
   * folder to still be there.
   */
  private folderOf(events: AgentEvent[]): string | undefined {
    const header = events.find((e) => e.type === "argus" && e.subtype === "header") as { cwd?: string } | undefined;
    if (!header?.cwd) return undefined;
    if (!existsSync(header.cwd) || !statSync(header.cwd).isDirectory())
      throw Object.assign(new Error(`The folder this session worked in is gone: ${header.cwd}`), { status: 409 });
    return header.cwd;
  }

  private open(
    id: string,
    roster: AgentProfile[],
    history?: History,
    workOf = id,
    folder?: string,
    start: Pick<StartOptions, "task" | "parent" | "background"> = {},
  ): Workspace {
    const allowed = [...READ_ONLY_TOOLS, ...VISUAL_KINDS.map(visualToolName), ...ARGUS_READ_ONLY];
    if (this.cfg.allowCode) allowed.push("Bash(python3:*)");
    if (this.cfg.allowWrite) allowed.push("Write", "Edit");
    const ws = new Workspace(
      id,
      this.cfg.runsDir,
      this.runtime,
      {
        // agents share one work folder, so files one makes are there for the others; a fork keeps its original's
        // folder, since its SDK sessions (and the files they refer to) live there
        // ...unless the user chose a folder of their own; attachments then stay in the session's folder
        cwd: folder ?? join(this.cfg.runsDir, "work", workOf),
        ...(folder ? { folder, attachmentsDir: join(this.cfg.runsDir, "work", workOf) } : {}),
        ...(start.task ? { task: start.task } : {}),
        ...(start.parent ? { parent: start.parent } : {}),
        model: this.cfg.model,
        permissionMode: this.cfg.permissionMode,
        allowedTools: allowed,
        // a session in a folder of the user's is work on a project: Claude Code's coding tools come back, and the
        // research brief, with its claims and charts, gives way to a short coding one. The task tools stay, so
        // the Board still shows what it is doing. Edits and commands still ask first, as the permission mode says.
        disallowedTools: folder ? OFF_TASK_TOOLS.filter((t) => !CODING_TOOLS.includes(t)) : OFF_TASK_TOOLS,
        appendSystemPrompt: (folder
          ? [CODING_INSTRUCTIONS, TASK_INSTRUCTIONS, teamPresets(this.presets.presets)]
          : [
              RESEARCH_INSTRUCTIONS,
              CLAIM_INSTRUCTIONS,
              VISUAL_INSTRUCTIONS,
              OBJECT_INSTRUCTIONS,
              TASK_INSTRUCTIONS,
              teamPresets(this.presets.presets),
            ]
        )
          .filter(Boolean)
          .join("\n\n"),
        // each agent gets its own argus server, wired to its own capabilities
        serversFor: (hooks) => ({ [ARGUS_SERVER]: createArgusServer(hooks) }),
        toolkit: this.toolkit,
        presets: this.presets,
        maxBusy: this.cfg.maxBusy,
        runtimeFor: (profile) => this.runtimeFor(profile),
        plugins: [this.cfg.pluginDir],
        claudePath: this.cfg.claudePath,
      },
      roster,
      history,
    );
    this.sessions.set(id, ws);
    if (!start.background) this.active = ws;
    if (this.cfg.stanceOn)
      ws.onAgentStart((agent, runner) => {
        const scorer = new StanceScorer({
          model: this.cfg.stanceModel,
          emit: (ev) => !runner.closed && runner.emit(ev),
        });
        ws.onEvent((ev) => ev.agent === agent && scorer.observe(ev));
        runner.onStatus((st) => st === "closed" && scorer.stop());
      });
    if (this.cfg.distillOn)
      ws.onAgentStart((agent, runner) => {
        const distiller = new Distiller({
          model: this.cfg.distillModel,
          emit: (ev) => !runner.closed && runner.emit(ev),
          log: (m) => console.warn(m),
        });
        ws.onEvent((ev) => ev.agent === agent && distiller.observe(ev));
        runner.onStatus((st) => st === "closed" && distiller.stop());
      });
    this.watchDocs(ws, folder);
    ws.onStatus((state) => this.announce({ type: "argus", subtype: "session", id, state }));
    this.announce({ type: "argus", subtype: "session", id, state: ws.status });
    return ws;
  }

  /** Tells the fleet when a session turns to another file or ticket: as it starts typing one, and at each call. */
  private watchDocs(ws: Workspace, cwd: string | undefined): void {
    const at = { cwd, repo: cwd && gitIdentity(cwd).repo };
    let typing = "";
    ws.onEvent((ev) => {
      if (ev.type === "argus" && ev.subtype === "drafting") {
        if (ev.call === typing) return;
        typing = String(ev.call);
        const mark = docMarks(logDocs(freshDocs(at), { ...ev, _t: 0 }), Date.now()).at(-1);
        if (!mark) return;
        this.drafts.set(ws.id, mark);
        this.fleetChanged();
      } else if (ev.type === "assistant" || ev.type === "result") {
        const calls = (ev as { message?: { content?: unknown } }).message?.content;
        const blocks = (Array.isArray(calls) ? calls : []) as { type?: string; name?: string; input?: unknown }[];
        const some = blocks.some(
          (b) => b.type === "tool_use" && docsOfCall(b.name ?? "", (b.input ?? {}) as Record<string, unknown>).length,
        );
        if (this.drafts.delete(ws.id) || some) this.fleetChanged();
      }
    });
  }

  closeAll(): void {
    this.inbox.stop();
    for (const s of this.sessions.values()) s.close();
    this.toolkit.close();
    this.presets.close();
  }

  /** Copies library agents into a new roster. With none named, one general agent with the default id. */
  private roster(ids?: string[]): AgentProfile[] {
    const picked = (ids ?? []).map((id) => {
      const a = this.library.get(id);
      if (!a) throw Object.assign(new Error(`No agent "${id}" in the library.`), { status: 400 });
      return a;
    });
    if (!picked.length) return [{ ...DEFAULT_PROFILE }];
    const taken: string[] = [];
    return picked.map((a) => {
      const id = slugId(a.id, taken);
      taken.push(id);
      return { ...a, id, libraryId: a.id };
    });
  }

  private inline(profiles: NonNullable<StartOptions["roster"]>): AgentProfile[] {
    if (profiles.length > 8) throw Object.assign(new Error("A session can have at most 8 agents."), { status: 400 });
    const taken: string[] = [];
    return profiles.map((p) => {
      const id = slugId(p.id ?? p.libraryId ?? p.name, taken);
      taken.push(id);
      return { ...p, id };
    });
  }

  private announce(ev: ArgusSessionState): void {
    const out = ev.id === this.active?.id ? { ...ev, active: true } : ev;
    for (const fn of this.lifecycle) fn(out);
    this.fleetChanged();
  }

  /** Second resolution, with a suffix if two sessions start in the same second. */
  private uniqueId(): string {
    const base = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    let id = base;
    for (let n = 2; this.sessions.has(id) || existsSync(join(this.cfg.runsDir, `${id}.jsonl`)); n++)
      id = `${base}-${n}`;
    return id;
  }
}

/** The team's own presets, named in the prompt so the agent knows it can use them (built-ins are in TASK_INSTRUCTIONS). */
function teamPresets(list: readonly Preset[]): string {
  const own = list.filter((p) => !PRESET_IDS.includes(p.id));
  const changed = list.filter((p) => PRESET_IDS.includes(p.id));
  if (!list.length) return "";
  return [
    own.length
      ? `Your team also has these presets for begin_task: ${own.map((p) => `${p.id} (${p.use})`).join("; ")}.`
      : "",
    changed.length ? `Your team has its own version of: ${changed.map((p) => p.id).join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}
