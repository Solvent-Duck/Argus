// A runtime that replays a recorded session instead of calling Claude, for UI work and tests.
// Each user turn plays the next recorded turn (split at `result` messages) at the recorded pace.
// Recorded control requests are re-asked through `canUseTool`, so permission prompts and questions
// round-trip through the real UI. Denying one skips to the end of that turn.

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { type AgentEvent, type ArgusControlRequest, type ContentBlock, isArgus } from "@argus/core";
import type { Runtime } from "./types.ts";

const strip = (ev: AgentEvent): AgentEvent => {
  const { _t, seq, ...rest } = ev;
  return rest as AgentEvent;
};

export function fakeRuntime(recording: AgentEvent[], { speed = 2 }: { speed?: number } = {}): Runtime {
  const controls = new Map<string, ArgusControlRequest>();
  const turns: AgentEvent[][] = [[]];
  for (const ev of recording) {
    if (isArgus(ev)) {
      if (ev.subtype === "control_request" && ev.tool_use_id) controls.set(ev.tool_use_id, ev);
      continue;
    }
    if (ev.type === "stream_event") continue;
    turns.at(-1)?.push(ev);
    if (ev.type === "result") turns.push([]);
  }
  const recorded = turns.filter((t) => t.length);

  return {
    name: "fake",
    start({ input, canUseTool }) {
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

      async function* play(): AsyncGenerator<AgentEvent> {
        let i = 0;
        for await (const _msg of input as AsyncIterable<SDKUserMessage>) {
          abort = new AbortController();
          interrupted = false;
          const turn = recorded[i++] ?? synthetic();
          let last = turn[0]?._t ?? 0;
          let skipToResult = false;
          for (const ev of turn) {
            if (interrupted) break;
            if (skipToResult && ev.type !== "result") continue;
            const t = ev._t ?? last;
            await sleep((t - last) / speed);
            last = t;
            if (interrupted) break;
            if (ev.type === "assistant") {
              const denied = await askFor(ev);
              if (denied) {
                yield strip(ev);
                yield denied;
                skipToResult = true;
                continue;
              }
            }
            yield strip(ev);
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

      /** Re-asks any recorded control for this message's tool calls. Returns a denial tool_result, or null. */
      async function askFor(ev: AgentEvent): Promise<AgentEvent | null> {
        const blocks = ((ev as { message?: { content?: unknown } }).message?.content ?? []) as ContentBlock[];
        if (!Array.isArray(blocks)) return null;
        for (const b of blocks) {
          if (b.type !== "tool_use") continue;
          const req = controls.get(String(b.id));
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
          if (res?.behavior === "deny")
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

      return {
        messages: play(),
        interrupt: async () => {
          interrupted = true;
          abort.abort();
        },
        setPermissionMode: async () => {},
        setModel: async () => {},
        close: () => {
          interrupted = true;
          abort.abort();
        },
      };
    },
  };
}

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
