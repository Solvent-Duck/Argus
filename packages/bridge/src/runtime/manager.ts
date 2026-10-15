// Owns live sessions (workspaces of agents) and the agent library. One session is "active": the one the UI follows.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { EffortLevel, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentProfile,
  type ArgusSessionState,
  CLAIM_INSTRUCTIONS,
  DEFAULT_PROFILE,
  RESEARCH_INSTRUCTIONS,
  VISUAL_INSTRUCTIONS,
  VISUAL_KINDS,
  visualToolName,
} from "@argus/core";
import type { StoredAttachment } from "../attachments.ts";
import type { Config } from "../config.ts";
import { ARGUS_READ_ONLY, ARGUS_SERVER, createArgusServer } from "../mcp/argus-server.ts";
import { StanceScorer } from "../stance.ts";
import { ToolkitStore } from "../toolkit.ts";
import { AgentLibrary, slugId } from "./library.ts";
import type { Runtime } from "./types.ts";
import { Workspace } from "./workspace.ts";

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

/** Which agents a new session starts with, and which one gets the first message. */
export interface StartOptions {
  /** library agent ids; the first is the lead. Omitted: one general agent */
  agents?: string[];
  /** or full profiles, e.g. library agents edited before the session started; the first is the lead */
  roster?: (Omit<AgentProfile, "id"> & { id?: string })[];
  /** which agent gets the first message (by its id in the roster); the first agent by default */
  to?: string;
}

export class SessionManager {
  private sessions = new Map<string, Workspace>();
  private lifecycle = new Set<(ev: ArgusSessionState) => void>();
  active: Workspace | null = null;
  readonly library: AgentLibrary;
  /** how integration calls are drawn; shared by every session */
  readonly toolkit: ToolkitStore;
  private cfg: Config;
  private runtime: Runtime;

  constructor(cfg: Config, runtime: Runtime) {
    this.cfg = cfg;
    this.runtime = runtime;
    this.library = new AgentLibrary(join(cfg.argusHome, "agents.json"));
    this.toolkit = new ToolkitStore(cfg.toolkitFile, cfg.projectToolkit);
  }

  get runtimeName(): string {
    return this.runtime.name;
  }

  get(id: string): Workspace | undefined {
    return this.sessions.get(id);
  }

  onLifecycle(fn: (ev: ArgusSessionState) => void): () => void {
    this.lifecycle.add(fn);
    return () => this.lifecycle.delete(fn);
  }

  /** Starts a session with its roster and first message. An idle active session is closed; a busy one blocks. */
  create(
    prompt: string,
    settings: SessionSettings = {},
    attachments: StoredAttachment[] = [],
    start: StartOptions = {},
  ): Workspace {
    const prev = this.active;
    if (prev && (prev.status === "running" || prev.status === "requires_action"))
      throw Object.assign(new Error("The current session is still working. Stop it first."), { status: 409 });
    prev?.close();

    const roster = start.roster?.length ? this.inline(start.roster) : this.roster(start.agents);
    // the composer's settings apply to the agent being addressed
    const lead = (roster.find((a) => a.id === start.to) ?? roster[0]) as AgentProfile;
    Object.assign(lead, {
      ...(settings.model && settings.model !== "default" ? { model: settings.model } : {}),
      ...(settings.permissionMode ? { permissionMode: settings.permissionMode } : {}),
      ...(settings.effort ? { effort: settings.effort } : {}),
    });

    const id = this.uniqueId();
    const allowed = [...READ_ONLY_TOOLS, ...VISUAL_KINDS.map(visualToolName), ...ARGUS_READ_ONLY];
    if (this.cfg.allowCode) allowed.push("Bash(python3:*)");
    if (this.cfg.allowWrite) allowed.push("Write", "Edit");
    const ws = new Workspace(
      id,
      this.cfg.runsDir,
      this.runtime,
      {
        // agents share one work folder, so files one makes are there for the others
        cwd: join(this.cfg.runsDir, "work", id),
        model: this.cfg.model,
        permissionMode: this.cfg.permissionMode,
        allowedTools: allowed,
        disallowedTools: OFF_TASK_TOOLS,
        appendSystemPrompt: [RESEARCH_INSTRUCTIONS, CLAIM_INSTRUCTIONS, VISUAL_INSTRUCTIONS].join("\n\n"),
        // each agent gets its own argus server, wired to its own capabilities
        serversFor: (hooks) => ({ [ARGUS_SERVER]: createArgusServer(hooks) }),
        toolkit: this.toolkit,
        plugins: [this.cfg.pluginDir],
        claudePath: this.cfg.claudePath,
      },
      roster,
    );
    this.sessions.set(id, ws);
    this.active = ws;
    if (this.cfg.stanceOn)
      ws.onAgentStart((agent, runner) => {
        const scorer = new StanceScorer({
          model: this.cfg.stanceModel,
          emit: (ev) => !runner.closed && runner.emit(ev),
        });
        ws.onEvent((ev) => ev.agent === agent && scorer.observe(ev));
        runner.onStatus((st) => st === "closed" && scorer.stop());
      });
    ws.onStatus((state) => this.announce({ type: "argus", subtype: "session", id, state }));
    this.announce({ type: "argus", subtype: "session", id, state: ws.status });
    const to = start.to && ws.agent(start.to) ? start.to : ws.lead;
    ws.send(prompt, "next", attachments, to);
    console.log(`session ${id} (${roster.map((a) => a.name).join(", ")}): ${prompt}`);
    return ws;
  }

  closeAll(): void {
    for (const s of this.sessions.values()) s.close();
    this.toolkit.close();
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
    for (const fn of this.lifecycle) fn(ev);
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
