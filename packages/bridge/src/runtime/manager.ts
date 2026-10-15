// Owns live sessions. One session is "active" at a time: the one the UI follows.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { EffortLevel, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import type { ArgusSessionState } from "@argus/core";
import { MARKER_INSTRUCTIONS, VISUAL_INSTRUCTIONS, VISUAL_KINDS, visualToolName } from "@argus/core";
import type { StoredAttachment } from "../attachments.ts";
import type { Config } from "../config.ts";
import { ARGUS_SERVER, createArgusServer } from "../mcp/argus-server.ts";
import { StanceScorer } from "../stance.ts";
import { AgentSession } from "./session.ts";
import type { Runtime, SessionOptions } from "./types.ts";

/** Per-session choices from the UI; anything unset falls back to the bridge's flags. */
export interface SessionSettings {
  model?: string;
  permissionMode?: PermissionMode;
  effort?: EffortLevel;
}

export const READ_ONLY_TOOLS = ["WebSearch", "WebFetch", "Read", "Grep", "Glob", "TodoWrite"];

export class SessionManager {
  private sessions = new Map<string, AgentSession>();
  private lifecycle = new Set<(ev: ArgusSessionState) => void>();
  active: AgentSession | null = null;
  private cfg: Config;
  private runtime: Runtime;

  constructor(cfg: Config, runtime: Runtime) {
    this.cfg = cfg;
    this.runtime = runtime;
  }

  get runtimeName(): string {
    return this.runtime.name;
  }

  get(id: string): AgentSession | undefined {
    return this.sessions.get(id);
  }

  onLifecycle(fn: (ev: ArgusSessionState) => void): () => void {
    this.lifecycle.add(fn);
    return () => this.lifecycle.delete(fn);
  }

  /** Starts a new session with its first turn. An idle active session is closed; a busy one blocks. */
  create(prompt: string, settings: SessionSettings = {}, attachments: StoredAttachment[] = []): AgentSession {
    const prev = this.active;
    if (prev && (prev.status === "running" || prev.status === "requires_action"))
      throw Object.assign(new Error("The current session is still working. Stop it first."), { status: 409 });
    prev?.close();

    const id = this.uniqueId();
    const allowed = [...READ_ONLY_TOOLS, ...VISUAL_KINDS.map(visualToolName)];
    if (this.cfg.allowCode) allowed.push("Bash(python3:*)");
    if (this.cfg.allowWrite) allowed.push("Write", "Edit");
    const options: SessionOptions = {
      cwd: join(this.cfg.runsDir, "work", id),
      model: settings.model && settings.model !== "default" ? settings.model : this.cfg.model,
      permissionMode: settings.permissionMode ?? this.cfg.permissionMode,
      ...(settings.effort ? { effort: settings.effort } : {}),
      allowedTools: allowed,
      appendSystemPrompt: `${MARKER_INSTRUCTIONS}\n\n${VISUAL_INSTRUCTIONS}`,
      mcpServers: { [ARGUS_SERVER]: createArgusServer() },
      claudePath: this.cfg.claudePath,
    };
    const s = new AgentSession(id, this.cfg.runsDir, this.runtime, options);
    this.sessions.set(id, s);
    this.active = s;
    if (this.cfg.stanceOn) {
      const scorer = new StanceScorer({ model: this.cfg.stanceModel, emit: (ev) => !s.closed && s.emit(ev) });
      s.onEvent((ev) => scorer.observe(ev));
      s.onStatus((st) => st === "closed" && scorer.stop());
    }
    s.onStatus((state) => this.announce({ type: "argus", subtype: "session", id, state }));
    this.announce({ type: "argus", subtype: "session", id, state: s.status });
    s.send(prompt, "next", attachments);
    console.log(`session ${id}: ${prompt}`);
    return s;
  }

  closeAll(): void {
    for (const s of this.sessions.values()) s.close();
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
