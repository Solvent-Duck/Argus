// A runtime that replays a recorded session instead of calling Claude, for UI work and tests.
// Each user turn plays the next recorded turn (split at `result` messages) at the recorded pace.
// Recorded control requests are re-asked through `canUseTool`, so permission prompts and questions
// round-trip through the real UI. Denying one skips to the end of that turn. Recorded MCP elicitations are
// re-asked through `onElicitation` at the point they happened, and an approved `save_toolkit` call really saves,
// so `/setup` replays end to end.

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentEvent,
  type ArgusControlRequest,
  type ContentBlock,
  isArgus,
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
      const sleep = (ms: number) =>
        new Promise<void>((resolve) => {
          if (abort.signal.aborted || ms <= 0) return resolve();
          const t = setTimeout(resolve, ms);
          abort.signal.addEventListener("abort", () => {
            clearTimeout(t);
            resolve();
          });
        });

      let rec: Recording | null = null;
      let init: SystemInitEvent | null = null;

      async function* play(): AsyncGenerator<AgentEvent> {
        let i = 0;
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
          rec ??= pick(text);
          const turn = rec.turns[i++] ?? synthetic();
          let last = turn[0]?._t ?? 0;
          let skipToResult = false;
          for (const ev of turn) {
            if (interrupted) break;
            if (skipToResult && ev.type !== "result") continue;
            const t = ev._t ?? last;
            await sleep((t - last) / speed);
            last = t;
            if (interrupted) break;
            if (isArgus(ev)) {
              if (ev.subtype === "control_request") await elicit(ev);
              continue;
            }
            if (ev.type === "system" && ev.subtype === "init") init = ev as SystemInitEvent;
            // like the SDK: the call arrives first, then the agent waits on the user for it
            yield strip(ev);
            if (ev.type === "assistant") {
              const denied = await askFor(ev);
              if (denied) {
                yield denied;
                skipToResult = true;
              } else saveToolkits(ev);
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
      async function askFor(ev: AgentEvent): Promise<AgentEvent | null> {
        const blocks = ((ev as { message?: { content?: unknown } }).message?.content ?? []) as ContentBlock[];
        if (!Array.isArray(blocks)) return null;
        for (const b of blocks) {
          if (b.type !== "tool_use") continue;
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

      /** An approved save_toolkit call saves for real, like the argus server would. */
      function saveToolkits(ev: AgentEvent): void {
        const blocks = ((ev as { message?: { content?: unknown } }).message?.content ?? []) as ContentBlock[];
        if (!Array.isArray(blocks)) return;
        for (const b of blocks) {
          if (b.type !== "tool_use" || b.name !== SAVE_TOOLKIT_TOOL) continue;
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
