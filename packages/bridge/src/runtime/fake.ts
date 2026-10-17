// A runtime that replays a recorded session instead of calling Claude, for UI work and tests.
// Each user turn plays the next recorded turn (split at `result` messages) at the recorded pace.
// Recorded control requests are re-asked through `canUseTool`, so permission prompts and questions
// round-trip through the real UI. Denying one skips to the end of that turn. Recorded MCP elicitations are
// re-asked through `onElicitation` at the point they happened, and an approved `save_toolkit` call really saves,
// so `/setup` replays end to end. `stopTask` ends a recorded sub-agent or background task early: the rest of its
// work (and its nested sub-agents') is skipped and a `stopped` task_notification takes its place. A recorded
// `consult_agent` call really asks the teammate (through the argus hooks) and plays their answer in place of the
// recorded one, so agent-to-agent consults run end to end; `post_note` and `read_notes` reach the team for real
// too. `preToolUse` is checked before each recorded call, and a refusal replaces the call's recorded result.

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentEvent,
  type ArgusControlRequest,
  CONSULT_TOOL,
  type ContentBlock,
  isArgus,
  POST_NOTE_TOOL,
  READ_NOTES_TOOL,
  SAVE_PRESETS_TOOL,
  SAVE_TOOLKIT_TOOL,
  type SystemInitEvent,
} from "@argus/core";
import type { LiveCapabilities, Runtime } from "./types.ts";

const strip = (ev: AgentEvent): AgentEvent => {
  const { _t, seq, ...rest } = ev;
  return rest as AgentEvent;
};

interface Recording {
  turns: AgentEvent[][];
  controls: Map<string, ArgusControlRequest>;
  /** whether the recorded user said no, by tool_use id */
  deniedInRecording: Set<string>;
}

function prepare(recording: AgentEvent[]): Recording {
  const controls = new Map<string, ArgusControlRequest>();
  const toolOf = new Map<string, string>();
  const deniedInRecording = new Set<string>();
  const turns: AgentEvent[][] = [[]];
  for (const ev of recording) {
    if (isArgus(ev)) {
      if (ev.subtype === "control_request" && ev.tool_use_id) {
        controls.set(ev.tool_use_id, ev);
        toolOf.set(ev.id, ev.tool_use_id);
      }
      if (ev.subtype === "control_response" && toolOf.has(ev.id)) {
        const r = ev.response;
        const no =
          (r.kind === "permission" && r.behavior === "deny") ||
          (r.kind === "question" && "dismissed" in r) ||
          (r.kind === "plan" && !r.approve);
        if (no) deniedInRecording.add(toolOf.get(ev.id) as string);
      }
      // elicitations have no tool call to hang off, so they replay in place
      if (ev.subtype === "control_request" && ev.kind === "elicitation") turns.at(-1)?.push(ev);
      continue;
    }
    if (ev.type === "stream_event") continue;
    turns.at(-1)?.push(ev);
    if (ev.type === "result") turns.push([]);
  }
  return { turns: turns.filter((t) => t.length), controls, deniedInRecording };
}

/**
 * `recordings` is one recording, or several by name. With several, a session plays the one whose name
 * appears in its first message ("plan-approve: add a changelog"), else the first.
 */
export function fakeRuntime(
  recordings: AgentEvent[] | Record<string, AgentEvent[]>,
  { speed = 2 }: { speed?: number } = {},
): Runtime {
  const byName = new Map(
    Object.entries(Array.isArray(recordings) ? { default: recordings } : recordings).map(([k, v]) => [k, prepare(v)]),
  );
  const pick = (text: string): Recording =>
    byName.get([...byName.keys()].find((k) => text.includes(k)) ?? "") ?? (byName.values().next().value as Recording);

  return {
    name: "fake",
    start({ input, canUseTool, onElicitation, options }) {
      let abort = new AbortController();
      let interrupted = false;
      /** wakes the current sleep early, so a stopped task's notification goes out right away */
      let wake: (() => void) | null = null;
      const sleep = (ms: number) =>
        new Promise<void>((resolve) => {
          if (abort.signal.aborted || ms <= 0) return resolve();
          const done = () => {
            clearTimeout(t);
            wake = null;
            resolve();
          };
          const t = setTimeout(done, ms);
          wake = done;
          abort.signal.addEventListener("abort", done);
        });

      // tasks: SDK task id -> the tool_use id whose scope its work carries, and which have finished or been stopped
      const taskScope = new Map<string, string>();
      const finished = new Set<string>();
      /** scopes (tool_use ids) whose remaining work is skipped */
      const stoppedScopes = new Set<string>();
      const stoppedTasks = new Set<string>();
      const injected: AgentEvent[] = [];
      /** calls that already have a result, and the scope each call was made in */
      const answered = new Set<string>();
      /** calls answered live (consults, notes) or refused by preToolUse, whose recorded results are skipped */
      const consulted = new Set<string>();
      const parentOf = new Map<string, string>();
      const track = (ev: AgentEvent) => {
        const blocks = (ev as { message?: { content?: unknown } }).message?.content;
        const parent = (ev as { parent_tool_use_id?: unknown }).parent_tool_use_id;
        for (const b of (Array.isArray(blocks) ? blocks : []) as ContentBlock[]) {
          if (b.type === "tool_result") answered.add(String(b.tool_use_id));
          if (b.type === "tool_use" && typeof parent === "string") parentOf.set(String(b.id), parent);
        }
      };

      const skipped = (ev: AgentEvent): boolean => {
        const blocks = (ev as { message?: { content?: unknown } }).message?.content;
        const list = (Array.isArray(blocks) ? blocks : []) as ContentBlock[];
        const parent = (ev as { parent_tool_use_id?: unknown }).parent_tool_use_id;
        if (typeof parent === "string" && stoppedScopes.has(parent)) {
          // a stopped sub-agent's own sub-agents stop with it
          for (const b of list) if (b.type === "tool_use") stoppedScopes.add(String(b.id));
          return true;
        }
        const task = taskOf(ev);
        if (task && stoppedTasks.has(task.task_id)) return true;
        // the stopped call's own recorded result: a stop already sent one; a consult's: the live answer replaced it
        return (
          ev.type === "user" &&
          list.some(
            (b) =>
              b.type === "tool_result" &&
              (stoppedScopes.has(String(b.tool_use_id)) || consulted.has(String(b.tool_use_id))),
          )
        );
      };

      let rec: Recording | null = null;
      let init: SystemInitEvent | null = null;

      async function* play(): AsyncGenerator<AgentEvent> {
        // a resumed session plays on from the turns it already took, in the recording it started with
        let i = options.resume?.turns ?? 0;
        for await (const msg of input as AsyncIterable<SDKUserMessage>) {
          abort = new AbortController();
          interrupted = false;
          const c = msg.message.content;
          const text =
            typeof c === "string"
              ? c
              : Array.isArray(c)
                ? c.map((b) => ("text" in b ? String(b.text) : "")).join(" ")
                : "";
          rec ??= pick(options.resume?.firstText || text);
          const turn = rec.turns[i++] ?? synthetic();
          let last = turn[0]?._t ?? 0;
          let skipToResult = false;
          for (const ev of turn) {
            if (interrupted) break;
            if (skipToResult && ev.type !== "result") continue;
            // a stopped task's work takes no time: the clock moves past it without waiting
            if (skipped(ev)) {
              last = ev._t ?? last;
              continue;
            }
            const t = ev._t ?? last;
            await sleep((t - last) / speed);
            last = t;
            yield* injected.splice(0);
            if (interrupted) break;
            if (skipped(ev)) continue;
            const task = taskOf(ev);
            if (task?.subtype === "task_started" && task.tool_use_id) taskScope.set(task.task_id, task.tool_use_id);
            if (task?.subtype === "task_notification") finished.add(task.task_id);
            if (isArgus(ev)) {
              if (ev.subtype === "control_request") await elicit(ev);
              continue;
            }
            if (ev.type === "system" && ev.subtype === "init") init = ev as SystemInitEvent;
            // like the SDK: the call arrives first, then the agent waits on the user for it
            track(ev);
            yield strip(ev);
            if (ev.type === "assistant") {
              // like the SDK: PreToolUse runs before the permission prompt, once per call
              const refusals = refuse(ev);
              const denied = await askFor(ev, refusals);
              if (denied) {
                yield denied;
                skipToResult = true;
              } else {
                saveToolkits(ev);
                for await (const reply of live(ev, refusals)) {
                  track(reply);
                  yield reply;
                }
              }
            }
          }
          if (interrupted)
            yield {
              type: "result",
              subtype: "error_during_execution",
              is_error: true,
              result: "Interrupted by the user.",
            };
        }
      }

      /**
       * Re-asks any recorded control for this message's tool calls. The recording carries on if the user
       * answers the way the recorded user did; if they say no where the recording said yes, the turn is cut
       * short with a denial tool_result.
       */
      async function askFor(ev: AgentEvent, refusals: Map<string, string>): Promise<AgentEvent | null> {
        const blocks = ((ev as { message?: { content?: unknown } }).message?.content ?? []) as ContentBlock[];
        if (!Array.isArray(blocks)) return null;
        for (const b of blocks) {
          if (b.type !== "tool_use" || refusals.has(String(b.id))) continue;
          const req = rec?.controls.get(String(b.id));
          if (!req) continue;
          const res = await canUseTool(
            String(b.name),
            (b.input ?? {}) as Record<string, unknown>,
            {
              signal: abort.signal,
              toolUseID: String(b.id),
              suggestions: [],
              requestId: `fake-${String(b.id)}`,
              ...(req.meta ?? {}),
            } as Parameters<typeof canUseTool>[2],
          );
          if (res?.behavior === "deny" && !rec?.deniedInRecording.has(String(b.id)))
            return {
              type: "user",
              parent_tool_use_id: null,
              message: {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: String(b.id), is_error: true, content: res.message }],
              },
            };
        }
        return null;
      }

      async function elicit(req: ArgusControlRequest): Promise<void> {
        const m = req.meta ?? {};
        await onElicitation(
          {
            serverName: String(m.serverName ?? "server"),
            message: String(m.message ?? ""),
            ...(m.mode ? { mode: m.mode } : {}),
            ...(m.url ? { url: m.url } : {}),
            ...(m.elicitationId ? { elicitationId: m.elicitationId } : {}),
            ...(m.requestedSchema ? { requestedSchema: m.requestedSchema } : {}),
            ...(m.title ? { title: m.title } : {}),
          } as Parameters<typeof onElicitation>[0],
          { signal: abort.signal } as Parameters<typeof onElicitation>[1],
        );
      }

      /**
       * Calls the team really answers: consult_agent asks the teammate, post_note and read_notes reach the
       * session's notes; and any call preToolUse refuses. Their live results replace the recorded ones.
       */
      /** The calls in this message preToolUse refuses, with why. */
      function refuse(ev: AgentEvent): Map<string, string> {
        const out = new Map<string, string>();
        const blocks = ((ev as { message?: { content?: unknown } }).message?.content ?? []) as ContentBlock[];
        if (!options.preToolUse || !Array.isArray(blocks)) return out;
        for (const b of blocks) {
          if (b.type !== "tool_use") continue;
          const reason = options.preToolUse(String(b.name), b.input);
          if (reason) out.set(String(b.id), reason);
        }
        return out;
      }

      async function* live(ev: AgentEvent, refusals: Map<string, string>): AsyncGenerator<AgentEvent> {
        const hooks = options.argus;
        const blocks = ((ev as { message?: { content?: unknown } }).message?.content ?? []) as ContentBlock[];
        if (!Array.isArray(blocks)) return;
        for (const b of blocks) {
          if (b.type !== "tool_use") continue;
          const i = (b.input ?? {}) as { agent?: string; question?: string; text?: string };
          let r: { text: string; ok: boolean } | null = null;
          const refused = refusals.get(String(b.id));
          try {
            if (refused) r = { text: refused, ok: false };
            else if (b.name === CONSULT_TOOL && hooks?.consult)
              r = await hooks.consult(String(i.agent ?? ""), String(i.question ?? ""), abort.signal);
            else if (b.name === POST_NOTE_TOOL && hooks?.postNote)
              r = { text: hooks.postNote(String(i.text ?? "")), ok: true };
            else if (b.name === READ_NOTES_TOOL && hooks?.readNotes) r = { text: hooks.readNotes(), ok: true };
          } catch (err) {
            r = { text: (err as Error).message, ok: false };
          }
          if (!r) continue;
          if (interrupted) return;
          consulted.add(String(b.id));
          yield {
            type: "user",
            parent_tool_use_id: (ev as { parent_tool_use_id?: string | null }).parent_tool_use_id ?? null,
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: String(b.id),
                  content: r.text,
                  ...(r.ok ? {} : { is_error: true }),
                },
              ],
            },
          };
        }
      }

      /** An approved save_toolkit (or save_presets) call saves for real, like the argus server would. */
      function saveToolkits(ev: AgentEvent): void {
        const blocks = ((ev as { message?: { content?: unknown } }).message?.content ?? []) as ContentBlock[];
        if (!Array.isArray(blocks)) return;
        for (const b of blocks) {
          if (b.type !== "tool_use") continue;
          // an approved save_presets saves for real too
          if (b.name === SAVE_PRESETS_TOOL) {
            const i = (b.input ?? {}) as { presets?: unknown; replace?: boolean };
            try {
              options.argus?.savePresets?.(i.presets, !!i.replace);
            } catch (err) {
              console.warn(`fake runtime: recorded presets not saved: ${(err as Error).message}`);
            }
            continue;
          }
          if (b.name !== SAVE_TOOLKIT_TOOL) continue;
          const i = (b.input ?? {}) as { entries?: unknown; replace?: boolean };
          try {
            options.argus?.saveToolkit?.(i.entries, !!i.replace);
          } catch (err) {
            console.warn(`fake runtime: recorded toolkit not saved: ${(err as Error).message}`);
          }
        }
      }

      return {
        messages: play(),
        interrupt: async () => {
          interrupted = true;
          abort.abort();
        },
        setPermissionMode: async () => {},
        stopTask: async (taskId: string) => {
          const scope = taskScope.get(taskId);
          if (!scope || finished.has(taskId) || stoppedTasks.has(taskId)) return;
          stoppedTasks.add(taskId);
          stoppedScopes.add(scope);
          finished.add(taskId);
          injected.push({
            type: "system",
            subtype: "task_notification",
            task_id: taskId,
            tool_use_id: scope,
            status: "stopped",
            output_file: "",
            summary: "Stopped by the user.",
          });
          // a foreground sub-agent's call returns once it is stopped; a background one already returned
          if (!answered.has(scope))
            injected.push({
              type: "user",
              parent_tool_use_id: parentOf.get(scope) ?? null,
              message: {
                role: "user",
                content: [
                  { type: "tool_result", tool_use_id: scope, is_error: true, content: "The user stopped this agent." },
                ],
              },
            });
          wake?.();
        },
        setModel: async () => {},
        supportedModels: async () => FAKE_MODELS,
        capabilities: async (): Promise<LiveCapabilities> => ({
          mcpServers: (init?.mcp_servers ?? []).map((s) => ({
            ...s,
            tools: (init?.tools ?? [])
              .filter((t) => t.startsWith(`mcp__${s.name}__`))
              .map((t) => ({ name: t.slice(`mcp__${s.name}__`.length) })),
          })),
          commands: (init?.slash_commands ?? []).map((name) => ({ name, description: "" })),
          agents: (init?.agents ?? []).map((name) => ({ name, description: "" })),
        }),
        close: () => {
          interrupted = true;
          abort.abort();
        },
      };
    },
  };
}

const FAKE_MODELS = [
  { value: "default", displayName: "Default", description: "The recording's own model" },
  { value: "opus", displayName: "Opus" },
  { value: "sonnet", displayName: "Sonnet" },
  { value: "haiku", displayName: "Haiku" },
];

function synthetic(): AgentEvent[] {
  return [
    {
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "The fake runtime has no more recorded turns to play." }],
      },
    },
    {
      type: "result",
      subtype: "success",
      is_error: false,
      result: "The fake runtime has no more recorded turns to play.",
    },
  ];
}

/** The task fields of a system/task_* message, or null. */
function taskOf(ev: AgentEvent): { subtype: string; task_id: string; tool_use_id?: string } | null {
  const e = ev as { type?: string; subtype?: unknown; task_id?: unknown; tool_use_id?: unknown };
  if (e.type !== "system" || typeof e.subtype !== "string" || typeof e.task_id !== "string") return null;
  return {
    subtype: e.subtype,
    task_id: e.task_id,
    ...(typeof e.tool_use_id === "string" ? { tool_use_id: e.tool_use_id } : {}),
  };
}
