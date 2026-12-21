// A runtime for any agent that speaks the Agent Client Protocol: Argus starts the agent's own program and talks
// JSON-RPC to it over stdin and stdout, one line a message. The agent's updates become protocol v2 events (core
// `ingest/acp.ts`), its permission requests go through the same `canUseTool` the Claude runtime uses, so they show
// as the same cards, and a turn is one `session/prompt`.
//
// The agent keeps its own tools, files and terminal: Argus advertises none of the client-side ones, so it watches
// and answers, and does not run anything on the agent's behalf. What an ACP agent does not get in this version:
// Argus's own tools (charts, consults, notes), its system-prompt additions, and resuming an earlier session.

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { type AcpState, type AgentEvent, acpPermission, acpTurnEnd, acpUpdate, freshAcp } from "@argus/core";
import { InputQueue } from "./input-queue.ts";
import type { ModelChoice, Runtime, RuntimeHandle, RuntimeInit } from "./types.ts";

type Json = Record<string, unknown>;
interface Rpc {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: Json;
  result?: unknown;
  error?: { code: number; message: string };
}

/** Line-delimited JSON-RPC 2.0 over a child's stdin and stdout. */
class Peer {
  private next = 0;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private buffer = "";
  private child: ChildProcessWithoutNullStreams;
  onNotify: (method: string, params: Json) => void = () => {};
  onRequest: (method: string, params: Json) => Promise<unknown> = async () => {
    throw new Error("Method not found");
  };

  constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => this.read(d));
  }

  call(method: string, params: Json): Promise<unknown> {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: Json): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  /** The agent is gone: nothing still waiting will be answered. */
  fail(err: Error): void {
    for (const w of this.waiting.values()) w.reject(err);
    this.waiting.clear();
  }

  private write(m: Rpc): void {
    if (this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(m)}\n`);
  }

  private read(data: string): void {
    this.buffer += data;
    for (let n = this.buffer.indexOf("\n"); n >= 0; n = this.buffer.indexOf("\n")) {
      const line = this.buffer.slice(0, n).trim();
      this.buffer = this.buffer.slice(n + 1);
      if (!line) continue;
      let m: Rpc;
      try {
        m = JSON.parse(line) as Rpc;
      } catch {
        continue; // not ours: an agent that logs to stdout
      }
      if (m.method && m.id !== undefined) {
        const id = m.id;
        this.onRequest(m.method, m.params ?? {}).then(
          (result) => this.write({ jsonrpc: "2.0", id, result }),
          (e: Error) => this.write({ jsonrpc: "2.0", id, error: { code: -32601, message: e.message } }),
        );
      } else if (m.method) this.onNotify(m.method, m.params ?? {});
      else if (typeof m.id === "number") {
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (m.error) w?.reject(new Error(m.error.message));
        else w?.resolve(m.result);
      }
    }
  }
}

/** The plain text of a user turn (attachments are named in it; ACP agents read them from the work folder). */
function promptText(content: unknown): string {
  if (typeof content === "string") return content;
  return (Array.isArray(content) ? content : [])
    .map((b) => ((b as { type?: string }).type === "text" ? String((b as { text?: unknown }).text ?? "") : ""))
    .filter(Boolean)
    .join("\n\n");
}

interface PermissionOption {
  optionId: string;
  kind: string;
}

/**
 * Starts `command` (the agent's ACP entry point, such as `cursor-agent acp`) for each agent that uses it.
 * `provider` names it in the recording.
 */
export function acpRuntime(provider: string, command: readonly string[]): Runtime {
  return {
    name: "acp",
    start({ input, options, canUseTool }: RuntimeInit): RuntimeHandle {
      const out = new InputQueue<AgentEvent>();
      const st: AcpState = freshAcp();
      const [bin = "", ...args] = command;
      const child = spawn(bin, args, {
        cwd: options.cwd,
        // ARGUS_HOSTED tells Argus's own hooks to stay quiet: this session is already on the canvas
        env: {
          ...process.env,
          ARGUS_HOSTED: "1",
          // ...and ARGUS_SESSION lets them tell the agents it launches which session started them
          ...(options.argusSession ? { ARGUS_SESSION: options.argusSession } : {}),
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const peer = new Peer(child);
      let sessionId = "";
      let models: ModelChoice[] = [];
      let ended = false;
      /** whether a prompt is with the agent, and whether a stop arrived before one was */
      let prompting = false;
      let stopFirst = false;
      /** permission requests still waiting on the user, to withdraw when the turn is stopped */
      const asking = new Set<AbortController>();
      const emit = (events: AgentEvent[]) => {
        if (!ended) for (const e of events) out.push(e);
      };
      const fail = (message: string) => {
        if (ended) return;
        emit([{ type: "result", subtype: "error_during_execution", is_error: true, result: message }]);
        ended = true;
        peer.fail(new Error(message));
        out.end();
      };

      child.on("error", (e: NodeJS.ErrnoException) =>
        fail(
          e.code === "ENOENT"
            ? `Could not start ${provider}: "${bin}" is not installed or not on the PATH.`
            : `Could not start ${provider}: ${e.message}`,
        ),
      );
      child.on("exit", (code) => fail(`${provider} exited${code ? ` with code ${code}` : ""}.`));
      child.stderr.on("data", (d) => process.stderr.write(d));

      peer.onNotify = (method, params) => {
        if (method === "session/update") emit(acpUpdate((params.update ?? {}) as Json, st));
      };
      peer.onRequest = async (method, params) => {
        if (method !== "session/request_permission") throw new Error("Method not found");
        const { call, events } = acpPermission(st, (params.toolCall ?? {}) as Json);
        emit(events);
        const choices = (Array.isArray(params.options) ? params.options : []) as PermissionOption[];
        const abort = new AbortController();
        asking.add(abort);
        try {
          const res = await canUseTool(call.name, call.input, {
            signal: abort.signal,
            toolUseID: call.id,
            suggestions: [],
          } as unknown as Parameters<typeof canUseTool>[2]);
          const answer = res as { behavior?: string; interrupt?: boolean } | null;
          const allowed = answer?.behavior === "allow";
          const pick = choices.find((c) => c.kind === (allowed ? "allow_once" : "reject_once"));
          // "deny and stop" also ends the turn
          if (!allowed && answer?.interrupt) peer.notify("session/cancel", { sessionId });
          return pick
            ? { outcome: { outcome: "selected", optionId: pick.optionId } }
            : { outcome: { outcome: "cancelled" } };
        } finally {
          asking.delete(abort);
        }
      };

      void (async () => {
        try {
          await peer.call("initialize", {
            protocolVersion: 1,
            // the agent uses its own files and terminal: Argus offers neither
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
            clientInfo: { name: "argus", version: "0.1.0" },
          });
          const s = (await peer.call("session/new", { cwd: options.cwd, mcpServers: [] })) as Json;
          sessionId = String(s.sessionId ?? "");
          const m = (s.models ?? {}) as {
            currentModelId?: string;
            availableModels?: { modelId: string; name?: string }[];
          };
          models = (m.availableModels ?? []).map((x) => ({ value: x.modelId, displayName: x.name ?? x.modelId }));
          emit([
            {
              type: "system",
              subtype: "init",
              session_id: sessionId,
              cwd: options.cwd,
              model: models.find((x) => x.value === m.currentModelId)?.displayName ?? m.currentModelId ?? provider,
              tools: [],
            },
          ]);
          for await (const msg of input) {
            const text = promptText((msg as { message?: { content?: unknown } }).message?.content);
            // stopped before the agent was ready for the turn: it never starts
            if (stopFirst) {
              stopFirst = false;
              emit(acpTurnEnd("cancelled", st));
              continue;
            }
            prompting = true;
            const r = (await peer.call("session/prompt", { sessionId, prompt: [{ type: "text", text }] })) as Json;
            prompting = false;
            emit(acpTurnEnd(String(r.stopReason ?? ""), st));
          }
        } catch (e) {
          fail(`${provider} stopped: ${(e as Error).message}`);
        } finally {
          ended = true;
          out.end();
          child.kill();
        }
      })();

      return {
        messages: out,
        interrupt: async () => {
          for (const a of asking) a.abort();
          if (prompting) peer.notify("session/cancel", { sessionId });
          else stopFirst = true;
        },
        // an ACP agent keeps its own modes and model; Argus's pickers do not reach them yet
        setPermissionMode: async () => {},
        setModel: async () => {},
        supportedModels: async () => models,
        close: () => {
          ended = true;
          out.end();
          child.kill();
        },
      };
    },
  };
}
