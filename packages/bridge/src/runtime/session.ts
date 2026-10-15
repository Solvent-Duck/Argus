// One live agent session: a long-lived runtime fed by streaming input, recorded to JSONL as it goes.

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PermissionMode, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentEvent,
  type ControlResponse,
  PROTOCOL_VERSION,
  type Priority,
  type SessionStatus,
} from "@argus/core";
import { makeCanUseTool, makeOnElicitation } from "../control/callbacks.ts";
import { PendingControls } from "../control/pending.ts";
import { InputQueue } from "./input-queue.ts";
import type { Runtime, RuntimeHandle, SessionOptions } from "./types.ts";

export type Listener = (ev: AgentEvent) => void;

export class AgentSession {
  readonly id: string;
  readonly file: string;
  readonly start = Date.now();
  readonly events: AgentEvent[] = [];
  status: SessionStatus = "starting";
  /** the SDK's own session id, from system/init; what `resume` takes */
  sdkSessionId: string | null = null;
  private seq = 0;
  private turns = 0;
  private input = new InputQueue<SDKUserMessage>();
  private controls: PendingControls;
  private handle: RuntimeHandle;
  private listeners = new Set<Listener>();
  private statusListeners = new Set<(s: SessionStatus) => void>();
  private busy = false;

  constructor(id: string, runsDir: string, runtime: Runtime, options: SessionOptions) {
    this.id = id;
    mkdirSync(runsDir, { recursive: true });
    mkdirSync(options.cwd, { recursive: true });
    this.file = join(runsDir, `${id}.jsonl`);
    writeFileSync(this.file, "");
    this.emit({
      type: "argus",
      subtype: "header",
      version: PROTOCOL_VERSION,
      session: id,
      created: new Date().toISOString(),
      runtime: runtime.name,
    });
    this.controls = new PendingControls(
      (ev) => this.emit(ev),
      () => this.refreshStatus(),
    );
    this.handle = runtime.start({
      input: this.input,
      options,
      canUseTool: makeCanUseTool(this.controls, (mode) => void this.setPermissionMode(mode)),
      onElicitation: makeOnElicitation(this.controls),
    });
    void this.pump();
  }

  onEvent(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onStatus(fn: (s: SessionStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  get closed(): boolean {
    return this.status === "closed";
  }

  /** Sends a user turn. While the agent is busy, `next` queues it and `now` interrupts the current turn. */
  send(text: string, priority: Priority = "next"): number {
    if (this.closed) throw Object.assign(new Error("This session has ended. Start a new one."), { status: 409 });
    const turn = ++this.turns;
    this.emit({ type: "argus", subtype: "turn", turn, text, priority });
    this.input.push({
      type: "user",
      parent_tool_use_id: null,
      priority,
      origin: { kind: "human" },
      message: { role: "user", content: text },
    });
    this.busy = true;
    this.refreshStatus();
    return turn;
  }

  respond(controlId: string, response: ControlResponse): boolean {
    return this.controls.respond(controlId, response);
  }

  async interrupt(): Promise<void> {
    this.controls.cancelAll("The user stopped the agent.");
    await this.handle.interrupt();
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    await this.handle.setPermissionMode(mode);
  }

  close(): void {
    if (this.closed) return;
    this.controls.cancelAll("The session was closed.");
    this.input.end();
    try {
      this.handle.close();
    } catch {
      /* already gone */
    }
    this.setStatus("closed");
  }

  /** Stamps, records and broadcasts. Also used by side processes (stance scoring) to add their events. */
  emit(ev: AgentEvent): void {
    const stamped = { ...ev, _t: Date.now() - this.start, seq: ++this.seq } as AgentEvent;
    this.events.push(stamped);
    appendFileSync(this.file, `${JSON.stringify(stamped)}\n`);
    for (const fn of this.listeners) fn(stamped);
  }

  private async pump(): Promise<void> {
    try {
      for await (const m of this.handle.messages) {
        if (m.type === "stream_event") continue; // partial deltas: not used yet
        if (m.type === "system" && m.subtype === "init" && typeof m.session_id === "string")
          this.sdkSessionId = m.session_id;
        this.emit(m);
        if (m.type === "result") {
          this.busy = false;
          this.refreshStatus();
        }
      }
    } catch (err) {
      if (!this.closed)
        this.emit({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          result: `The agent stopped unexpectedly: ${(err as Error).message}`,
        });
    } finally {
      this.controls.cancelAll("The session ended.");
      this.input.end();
      this.setStatus("closed");
    }
  }

  private refreshStatus(): void {
    if (this.closed) return;
    this.setStatus(this.controls.size ? "requires_action" : this.busy ? "running" : "idle");
  }

  private setStatus(s: SessionStatus): void {
    if (this.status === s) return;
    this.status = s;
    this.emit({ type: "argus", subtype: "session", id: this.id, state: s });
    for (const fn of this.statusListeners) fn(s);
  }
}
