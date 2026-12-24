// A runtime for any agent that speaks the Agent Client Protocol: Argus starts the agent's own program and talks
// JSON-RPC to it over stdin and stdout, one line a message. The agent's updates become protocol v2 events (core
// `ingest/acp.ts`), its permission requests go through the same `canUseTool` the Claude runtime uses, so they show
// as the same cards, and a turn is one `session/prompt`.
//
// The agent keeps its own tools, files and terminal: Argus advertises none of the client-side ones, so it watches
// and answers, and does not run anything on the agent's behalf. What it adds is what a Claude agent here gets too:
//  - Argus's own tools (charts, tasks, consults, notes), over a loopback MCP address made for this agent
//    (`mcp/http.ts`), where the agent takes MCP servers over HTTP.
//  - Its instructions, which ACP has no field every agent reads for: they go in front of the first prompt.
//  - The permission mode: "plan" is the agent's own plan mode where it has one, and "accept edits" answers its
//    requests to edit without asking. What the agent does without asking stays the agent's own setting, but for an
//    agent whose modes Argus knows (`AcpExtras.modes`): it is put in the one that means the same.
//  - The model, among those the agent offers.
//  - Its earlier session when it is picked up again, if it can load one. If it cannot, or the session is a fork
//    (ACP has no way to branch one), it starts a new session and is given what was said so far.

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { type AcpState, type AgentEvent, acpPermission, acpTurnEnd, acpUpdate, freshAcp } from "@argus/core";
import { ARGUS_SERVER } from "../mcp/argus-server.ts";
import { type ArgusHttp, serveArgus } from "../mcp/http.ts";
import { InputQueue } from "./input-queue.ts";
import type { LiveCapabilities, ModelChoice, Runtime, RuntimeHandle, RuntimeInit } from "./types.ts";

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
    // a write can find the agent already gone (closed while a request of its waited, say). Its exit is what says so to
    // the session; unheard, this error would end the bridge and every other session with it
    child.stdin.on("error", () => {});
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

/** A user turn as ACP content: its text, and its images for an agent that takes them (files are named in the text). */
function promptBlocks(content: unknown, images: boolean): Json[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return (Array.isArray(content) ? content : []).flatMap((b: Json): Json[] => {
    if (b.type === "text" && b.text) return [{ type: "text", text: String(b.text) }];
    const src = b.source as { type?: string; media_type?: string; data?: string } | undefined;
    return images && b.type === "image" && src?.type === "base64"
      ? [{ type: "image", mimeType: src.media_type, data: src.data }]
      : [];
  });
}

/** What comes before the first prompt: Argus's instructions, and an earlier conversation the agent could not load. */
export function preamble(instructions?: string, transcript?: string): string {
  return [
    instructions?.trim() &&
      `<argus-instructions>\nHow to work in this session, from Argus, the app you are running in. Not a request: the user's message follows.\n\n${instructions.trim()}\n</argus-instructions>`,
    transcript?.trim() &&
      `<argus-earlier-conversation>\nWhat you and the user said before this session was picked up again.\n\n${transcript.trim()}\n</argus-earlier-conversation>`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

interface Choice {
  value: string;
  name?: string;
  description?: string;
}
/** What a session says about itself when it opens: older agents list modes and models, newer ones "config options". */
interface Opened {
  sessionId?: string;
  modes?: { currentModeId?: string; availableModes?: { id: string }[] };
  models?: { currentModelId?: string; availableModels?: { modelId: string; name?: string; description?: string }[] };
  configOptions?: {
    id: string;
    category?: string;
    currentValue?: unknown;
    options?: (Choice | { options: Choice[] })[];
  }[];
}

/** Edits, under the names `acpTool` gives them: what "accept edits" lets through. */
const EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** What Argus knows about one agent beyond how to start it. */
export interface AcpExtras {
  /** what to run in a terminal to sign in, said when the agent answers that nobody is */
  signIn?: string;
  /** its own mode for each of Argus's, for an agent whose own default does more without asking than Argus's */
  modes?: Partial<Record<PermissionMode, string>>;
}

interface PermissionOption {
  optionId: string;
  kind: string;
}

/**
 * Starts `command` (the agent's ACP entry point, such as `cursor-agent acp`) for each agent that uses it.
 * `provider` names it in the recording.
 */
export function acpRuntime(
  provider: string,
  command: readonly string[],
  { signIn, modes: own }: AcpExtras = {},
): Runtime {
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
      let model = "";
      /** how the model is set: a config option by id, or the older method */
      let modelOption = "";
      let modes: string[] = [];
      let baseMode = "";
      /** the agent's own mode it is in now */
      let ownMode = "";
      let mode = options.permissionMode;
      let commands: LiveCapabilities["commands"] = [];
      let argus: ArgusHttp | null = null;
      /** an earlier session is being loaded: the agent plays its history back, which the recording already has */
      let replaying = false;
      let opened: () => void = () => {};
      let failed: (e: Error) => void = () => {};
      const ready = new Promise<void>((resolve, reject) => {
        opened = resolve;
        failed = reject;
      });
      ready.catch(() => {}); // said through the stream; whoever is waiting on it hears too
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
        failed(new Error(message));
        argus?.close();
        out.end();
      };

      /** Reads what an opened session offers. A session that was loaded may say less than a new one. */
      const learn = (s: Opened) => {
        sessionId = s.sessionId || sessionId;
        const option = s.configOptions?.find((o) => o.category === "model" || o.id === "model");
        if (option) {
          modelOption = option.id;
          model = String(option.currentValue ?? "");
          models = (option.options ?? [])
            .flatMap((o) => ("options" in o ? o.options : [o]))
            .map((o) => ({
              value: o.value,
              displayName: o.name ?? o.value,
              ...(o.description ? { description: o.description } : {}),
            }));
        } else if (s.models) {
          model = s.models.currentModelId ?? "";
          models = (s.models.availableModels ?? []).map((m) => ({
            value: m.modelId,
            displayName: m.name ?? m.modelId,
            ...(m.description ? { description: m.description } : {}),
          }));
        }
        modes = (s.modes?.availableModes ?? []).map((m) => m.id);
        baseMode = s.modes?.currentModeId ?? "";
        ownMode = baseMode;
      };
      const useModel = async (value: string) => {
        await (modelOption
          ? peer.call("session/set_config_option", { sessionId, configId: modelOption, value })
          : peer.call("session/set_model", { sessionId, modelId: value }));
        model = value;
      };
      /**
       * Puts the agent in its own mode for this one. Where Argus does not know its modes, only planning is one of
       * them; the others differ in what Argus answers when it is asked.
       */
      const useMode = async (next: typeof mode) => {
        mode = next;
        const known = own?.[next];
        // never on in a mode that may ask less than the one that was meant
        if (known && !modes.includes(known)) throw new Error(`it no longer has the "${known}" mode Argus runs it in`);
        const modeId = known ? known : next === "plan" && modes.includes("plan") ? next : baseMode;
        if (modeId === ownMode) return;
        await peer.call("session/set_mode", { sessionId, modeId });
        ownMode = modeId;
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
        if (method !== "session/update") return;
        const update = (params.update ?? {}) as Json;
        if (update.sessionUpdate === "available_commands_update" && Array.isArray(update.availableCommands))
          commands = (update.availableCommands as { name?: string; description?: string }[]).map((c) => ({
            name: String(c.name ?? ""),
            description: String(c.description ?? ""),
          }));
        if (!replaying) emit(acpUpdate(update, st));
      };
      peer.onRequest = async (method, params) => {
        if (method !== "session/request_permission") throw new Error("Method not found");
        const { call, events } = acpPermission(st, (params.toolCall ?? {}) as Json);
        emit(events);
        const choices = (Array.isArray(params.options) ? params.options : []) as PermissionOption[];
        const reply = (allow: boolean) => {
          const pick = choices.find((c) => c.kind === (allow ? "allow_once" : "reject_once"));
          return {
            outcome: pick ? { outcome: "selected", optionId: pick.optionId } : { outcome: "cancelled" },
          };
        };
        // the same rules a Claude agent has: a stale write is refused, Argus's own drawing tools never ask, and the
        // permission mode settles the rest it covers
        if (options.preToolUse?.(call.name, call.input)) return reply(false);
        if (call.name.startsWith(`mcp__${ARGUS_SERVER}__`) && options.allowedTools.includes(call.name))
          return reply(true);
        if (mode === "acceptEdits" && EDITS.has(call.name)) return reply(true);
        if (mode === "dontAsk") return reply(false);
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
          // "deny and stop" also ends the turn
          if (!allowed && answer?.interrupt) peer.notify("session/cancel", { sessionId });
          return reply(allowed);
        } finally {
          asking.delete(abort);
        }
      };

      void (async () => {
        try {
          const hello = (await peer.call("initialize", {
            protocolVersion: 1,
            // the agent uses its own files and terminal: Argus offers neither
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
            clientInfo: { name: "argus", version: "0.1.0" },
          })) as {
            agentCapabilities?: {
              loadSession?: boolean;
              mcpCapabilities?: { http?: boolean };
              promptCapabilities?: { image?: boolean };
              sessionCapabilities?: { resume?: unknown };
            };
          };
          const can = hello.agentCapabilities ?? {};
          if (options.argus && can.mcpCapabilities?.http) argus = await serveArgus(options.argus);
          const where = {
            cwd: options.cwd,
            mcpServers: argus
              ? [
                  {
                    type: "http",
                    name: ARGUS_SERVER,
                    url: argus.url,
                    headers: [{ name: "Authorization", value: `Bearer ${argus.token}` }],
                  },
                ]
              : [],
          };
          const past = options.resume;
          const method = can.sessionCapabilities?.resume
            ? "session/resume"
            : can.loadSession
              ? "session/load"
              : undefined;
          let loaded = false;
          if (past?.sessionId && !past.fork && method) {
            replaying = true;
            try {
              learn({ ...((await peer.call(method, { sessionId: past.sessionId, ...where })) as Opened) });
              sessionId ||= past.sessionId;
              loaded = true;
            } catch {
              // it no longer has that session: start a new one and tell it what was said
            }
            replaying = false;
          }
          if (!loaded) learn((await peer.call("session/new", where)) as Opened);
          if (options.model && options.model !== model && models.some((x) => x.value === options.model))
            await useModel(options.model);
          await useMode(mode);
          opened();
          // a loaded session was told when it began
          let before = loaded ? "" : preamble(options.appendSystemPrompt, past?.transcript);
          emit([
            {
              type: "system",
              subtype: "init",
              session_id: sessionId,
              cwd: options.cwd,
              model: models.find((x) => x.value === model)?.displayName || model || provider,
              tools: [],
            },
          ]);
          for await (const msg of input) {
            const content = (msg as { message?: { content?: unknown } }).message?.content;
            // stopped before the agent was ready for the turn: it never starts
            if (stopFirst) {
              stopFirst = false;
              emit(acpTurnEnd("cancelled", st));
              continue;
            }
            prompting = true;
            const prompt = promptBlocks(content, !!can.promptCapabilities?.image);
            if (before) prompt.unshift({ type: "text", text: before });
            before = "";
            const r = (await peer.call("session/prompt", { sessionId, prompt })) as Json;
            prompting = false;
            emit(acpTurnEnd(String(r.stopReason ?? ""), st));
          }
        } catch (e) {
          const why = (e as Error).message;
          fail(
            signIn && /authentication required|not (logged|signed) in/i.test(why)
              ? `${provider} is not signed in. Run \`${signIn}\` in a terminal, then try again.`
              : // its own words offer flags that skip the question, or every question: whoever reads this may be an agent
                /workspace trust required|is not trusted/i.test(why)
                ? `${provider} does not work in ${options.cwd} until you trust that folder. Run \`${bin}\` there, answer its question, then try again.`
                : `${provider} stopped: ${why}`,
          );
        } finally {
          ended = true;
          argus?.close();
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
        setPermissionMode: async (next) => {
          await ready;
          await useMode(next);
        },
        setModel: async (value) => {
          await ready;
          const next = value ?? models[0]?.value;
          if (next && next !== model) await useModel(next);
        },
        supportedModels: async () => {
          await ready.catch(() => {});
          return models;
        },
        capabilities: async () => {
          await ready.catch(() => {});
          return {
            mcpServers: argus ? [{ name: ARGUS_SERVER, status: "connected" }] : [],
            commands,
            agents: [],
          };
        },
        close: () => {
          ended = true;
          failed(new Error("The session was closed."));
          argus?.close();
          out.end();
          child.kill();
        },
      };
    },
  };
}
