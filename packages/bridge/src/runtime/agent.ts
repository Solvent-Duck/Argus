// One agent in a workspace: a long-lived runtime fed by streaming input. It hands every event to the
// workspace, which tags it with this agent, stamps it, records it and broadcasts it.

import { mkdirSync } from "node:fs";
import type { PermissionMode, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentEvent,
  type ControlResponse,
  draftInput,
  type Priority,
  type SessionStatus,
  type SystemInitEvent,
} from "@argus/core";
import { buildContent, type StoredAttachment } from "../attachments.ts";
import { makeCanUseTool, makeOnElicitation } from "../control/callbacks.ts";
import { PendingControls } from "../control/pending.ts";
import { InputQueue } from "./input-queue.ts";
import type { LiveCapabilities, Runtime, RuntimeHandle, SessionOptions } from "./types.ts";

export class AgentRunner {
  /** the agent's id in the workspace; prefixes its control and queue ids */
  readonly id: string;
  status: SessionStatus = "starting";
  /** the SDK's own session id, from system/init; what `resume` takes */
  sdkSessionId: string | null = null;
  /** the latest system/init: tools, servers, skills, commands, agents, plugins */
  init: SystemInitEvent | null = null;
  private turns = 0;
  private sink: (ev: AgentEvent) => void;
  private input = new InputQueue<SDKUserMessage>();
  private controls: PendingControls;
  private handle: RuntimeHandle;
  private statusListeners = new Set<(s: SessionStatus) => void>();
  /** turns sent to the agent that have not finished yet (0 or 1: the bridge sends one turn at a time) */
  private busy = false;
  /** messages sent while busy, held until the current turn ends */
  private queue: { id: string; text: string; priority: Priority; attachments: StoredAttachment[]; thread?: string }[] =
    [];
  /** the consult the current turn answers: its events carry it as `thread` */
  private thread: string | null = null;
  private resultListeners = new Set<(thread: string | null, result: AgentEvent) => void>();
  private cwd: string;
  /** where attached files go, when not the working folder */
  private filesDir: string | undefined;
  private queued = 0;

  /** sends an event to open pages without recording it (the answer as it types) */
  private live: (ev: AgentEvent) => void;

  constructor(
    id: string,
    runtime: Runtime,
    options: SessionOptions,
    sink: (ev: AgentEvent) => void,
    history: RunnerHistory = { turns: 0, controls: 0, queued: 0 },
    live: (ev: AgentEvent) => void = () => {},
  ) {
    this.id = id;
    this.sink = sink;
    this.live = live;
    this.cwd = options.cwd;
    this.filesDir = options.attachmentsDir;
    // a resumed agent carries on numbering its turns, controls and queued messages
    this.turns = history.turns;
    this.queued = history.queued;
    mkdirSync(options.cwd, { recursive: true });
    this.emit({
      type: "argus",
      subtype: "settings",
      permissionMode: options.permissionMode,
      model: options.model ?? "default",
      ...(options.effort ? { effort: options.effort } : {}),
    });
    this.controls = new PendingControls(
      (ev) => this.emit(ev),
      () => this.refreshStatus(),
      `${id}.`,
      history.controls,
    );
    this.handle = runtime.start({
      input: this.input,
      options,
      canUseTool: makeCanUseTool(this.controls, (mode) => void this.setPermissionMode(mode)),
      onElicitation: makeOnElicitation(this.controls),
    });
    void this.pump();
  }

  onStatus(fn: (s: SessionStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  get closed(): boolean {
    return this.status === "closed";
  }

  /** Turns sent so far. */
  get turn(): number {
    return this.turns;
  }

  /** Whether a turn is in progress. */
  get working(): boolean {
    return this.busy;
  }

  /** Called when a turn ends, with the consult it answered (if any) and its `result` message. */
  onResult(fn: (thread: string | null, result: AgentEvent) => void): () => void {
    this.resultListeners.add(fn);
    return () => this.resultListeners.delete(fn);
  }

  /**
   * Sends a user turn. While the agent is busy, `next` holds it until the current turn ends, and `now` stops
   * the current turn and sends it first. The bridge sends one turn at a time, so turns never interleave.
   */
  send(
    text: string,
    priority: Priority = "next",
    attachments: StoredAttachment[] = [],
    /** the consult this turn answers */
    thread?: string,
    /** a message the workspace held (for a free slot) that this turn now sends */
    held?: string,
  ): { turn: number } | { queued: string } {
    if (this.closed) throw Object.assign(new Error("This session has ended. Start a new one."), { status: 409 });
    if (!this.busy) return { turn: this.dispatch(text, priority, attachments, held, thread) };
    const id = `${this.id}.q${++this.queued}`;
    const item = { id, text, priority, attachments, ...(thread ? { thread } : {}) };
    const refs = attachments.map(({ file, ...ref }) => ref);
    this.emit({
      type: "argus",
      subtype: "queued",
      id,
      text,
      ...(refs.length ? { attachments: refs } : {}),
      ...(thread ? { thread } : {}),
    });
    if (priority === "now") {
      this.queue.unshift(item);
      void this.interrupt();
    } else this.queue.push(item);
    return { queued: id };
  }

  /** Withdraws a held message. Returns false if it already went out. */
  cancelQueued(id: string): boolean {
    const i = this.queue.findIndex((q) => q.id === id);
    if (i < 0) return false;
    this.queue.splice(i, 1);
    this.emit({ type: "argus", subtype: "dequeued", id });
    return true;
  }

  /** Withdraws every held message (the agent is out of budget, say). */
  cancelAllQueued(): void {
    for (const q of [...this.queue]) this.cancelQueued(q.id);
  }

  /** Withdraws the turn answering a consult: drops it if it is still held, or stops it if it is running. */
  withdraw(thread: string): void {
    const held = this.queue.find((q) => q.thread === thread);
    if (held) this.cancelQueued(held.id);
    else if (this.thread === thread) void this.interrupt();
  }

  private dispatch(
    text: string,
    priority: Priority,
    attachments: StoredAttachment[] = [],
    queued?: string,
    thread?: string,
  ): number {
    const turn = ++this.turns;
    this.thread = thread ?? null;
    const { content, refs } = buildContent(text, attachments, this.filesDir ?? this.cwd, !!this.filesDir);
    this.emit({
      type: "argus",
      subtype: "turn",
      turn,
      text,
      priority,
      ...(refs.length ? { attachments: refs } : {}),
      ...(queued ? { queued } : {}),
    });
    this.input.push({
      type: "user",
      parent_tool_use_id: null,
      priority,
      origin: { kind: "human" },
      message: { role: "user", content: content as SDKUserMessage["message"]["content"] },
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

  /** Stops one of this agent's sub-agents or background tasks. */
  async stopTask(taskId: string): Promise<void> {
    if (!this.handle.stopTask) throw Object.assign(new Error("This runtime cannot stop tasks."), { status: 501 });
    await this.handle.stopTask(taskId);
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    await this.handle.setPermissionMode(mode);
    this.emit({ type: "argus", subtype: "settings", permissionMode: mode });
  }

  async setModel(model: string): Promise<void> {
    await this.handle.setModel(model === "default" ? undefined : model);
    this.emit({ type: "argus", subtype: "settings", model });
  }

  supportedModels() {
    return this.handle.supportedModels();
  }

  close(): void {
    if (this.closed) return;
    this.controls.cancelAll("The session was closed.");
    for (const q of this.queue.splice(0)) this.emit({ type: "argus", subtype: "dequeued", id: q.id });
    this.input.end();
    try {
      this.handle.close();
    } catch {
      /* already gone */
    }
    this.setStatus("closed");
  }

  /** What the agent can use: the init message, plus live MCP tool lists, commands and agents when the runtime has them. */
  async capabilities(): Promise<{ init: SystemInitEvent | null; live: LiveCapabilities | null }> {
    let live: LiveCapabilities | null = null;
    try {
      live = (await this.handle.capabilities?.()) ?? null;
    } catch {
      live = null;
    }
    return { init: this.init, live };
  }

  /** Hands an event to the workspace. Also used by side processes (stance scoring) to add this agent's events. */
  emit(ev: AgentEvent): void {
    this.sink(this.thread && !ev.thread ? { ...ev, thread: this.thread } : ev);
  }

  private async pump(): Promise<void> {
    try {
      // the message each scope (main, or a sub-agent's tool_use id) is streaming, for its final usage
      const streaming = new Map<string, string>();
      const typing = new Typing();
      const drafts = new Drafts();
      for await (const m of this.handle.messages) {
        if (m.type === "stream_event") {
          // partial deltas are not recorded; only each call's final output token count
          const usage = finalUsage(m, streaming);
          if (usage) this.emit(usage);
          const partial = typing.add(m, streaming);
          if (partial) this.live(partial);
          const draft = drafts.add(m);
          if (draft) this.live(draft);
          continue;
        }
        if (m.type === "system" && m.subtype === "init") {
          this.init = m as SystemInitEvent;
          if (typeof m.session_id === "string") this.sdkSessionId = m.session_id;
        }
        this.emit(m);
        if (m.type === "result") {
          this.busy = false;
          const answered = this.thread;
          this.thread = null;
          for (const fn of this.resultListeners) fn(answered, m);
          const next = this.queue.shift();
          if (next && !this.closed) this.dispatch(next.text, next.priority, next.attachments, next.id, next.thread);
          else this.refreshStatus();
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

/** What a resumed agent already did, so its new ids and turn numbers carry on from the recording. */
export interface RunnerHistory {
  turns: number;
  controls: number;
  queued: number;
}

/**
 * The main thread's answer as it streams: text deltas accumulated per model call, sent at most every 80ms as
 * `argus/partial`. Never recorded; the finished message replaces it.
 */
export class Typing {
  private text = new Map<string, string>();
  private sent = 0;

  add(m: AgentEvent, streaming: Map<string, string>, now = Date.now()): AgentEvent | null {
    if ((m as { parent_tool_use_id?: unknown }).parent_tool_use_id) return null;
    const e = (m as { event?: { type?: string; delta?: { type?: string; text?: string } } }).event;
    if (e?.type !== "content_block_delta" || e.delta?.type !== "text_delta" || !e.delta.text) return null;
    const message = streaming.get("main");
    if (!message) return null;
    const text = (this.text.get(message) ?? "") + e.delta.text;
    this.text.set(message, text);
    if (this.text.size > 4) this.text.delete(this.text.keys().next().value as string);
    if (now - this.sent < 80) return null;
    this.sent = now;
    return { type: "argus", subtype: "partial", message, text };
  }
}

/**
 * A file or a ticket as an agent types it into a call: what the call says so far, sent at most every 120ms as
 * `argus/drafting`. Never recorded; the call itself replaces it.
 */
export class Drafts {
  /** the call each scope is typing, by the block it is */
  private open = new Map<string, { call: string; name: string; json: string; sent: number }>();

  add(m: AgentEvent, now = Date.now()): AgentEvent | null {
    const raw = m as {
      parent_tool_use_id?: unknown;
      event?: {
        type?: string;
        index?: number;
        content_block?: { type?: string; id?: string; name?: string };
        delta?: { type?: string; partial_json?: string };
      };
    };
    const e = raw.event;
    const key = `${raw.parent_tool_use_id ?? "main"} ${e?.index ?? 0}`;
    if (e?.type === "content_block_start") {
      const b = e.content_block;
      if (b?.type === "tool_use" && b.id && b.name) this.open.set(key, { call: b.id, name: b.name, json: "", sent: 0 });
      else this.open.delete(key);
      return null;
    }
    const at = this.open.get(key);
    if (!at) return null;
    if (e?.type === "content_block_stop") this.open.delete(key);
    if (e?.type !== "content_block_delta" || e.delta?.type !== "input_json_delta") return null;
    at.json += e.delta.partial_json ?? "";
    if (now - at.sent < 120) return null;
    at.sent = now;
    const input = draftInput(at.name, at.json);
    return input && { type: "argus", subtype: "drafting", call: at.call, name: at.name, input };
  }
}

/** Reads a model call's final output tokens out of the partial-message stream. */
export function finalUsage(m: AgentEvent, streaming: Map<string, string>): AgentEvent | null {
  const raw = m as { event?: { type?: string; message?: { id?: string }; usage?: { output_tokens?: number } } };
  const scope = String((m as { parent_tool_use_id?: unknown }).parent_tool_use_id ?? "main");
  const e = raw.event;
  if (e?.type === "message_start" && e.message?.id) streaming.set(scope, e.message.id);
  else if (e?.type === "message_delta" && typeof e.usage?.output_tokens === "number") {
    const message = streaming.get(scope);
    if (message) return { type: "argus", subtype: "usage", message, output: e.usage.output_tokens };
  }
  return null;
}
