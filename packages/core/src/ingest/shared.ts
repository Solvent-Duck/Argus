// What every provider's mapping does the same way: open the recording, track the session's status, and write a
// tool call and its result as the messages the adapter already reads.

import { type AgentEvent, PROTOCOL_VERSION, type SessionStatus, type ToolKindHint } from "../events.ts";
import type { HookLine, IngestState } from "../ingest.ts";

/**
 * The turn a session's work sits in when no prompt was reported for it: Argus first saw the session mid-turn, or
 * its provider reports none (a headless Cursor run).
 */
export const JOINED_TEXT = "(prompt not reported)";
/** Whether a turn's text is that placeholder, in this wording or the one recordings were first made with. */
export const isPlaceholderTurn = (text: unknown): boolean =>
  text === JOINED_TEXT || text === "(already running when Argus first saw it)";

export const str = (v: unknown): string => (typeof v === "string" ? v : "");
export const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** A tool's structured result as the text a `tool_result` block carries. */
export function resultText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v == null) return "";
  // content blocks, as MCP tools answer: what they say, not how it was packed
  if (Array.isArray(v) && v.length && v.every((b) => str(obj(b).type)))
    return v.map((b) => str(obj(b).text) || `(${str(obj(b).type)})`).join("\n");
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export interface SessionInfo {
  provider: string;
  /** the provider's own id for the session */
  sessionId: string;
  cwd?: string;
  model?: string;
  permissionMode?: string;
}

/**
 * A tool call in Argus's terms. Where a provider's tool is one the adapter knows under Claude Code's name (a shell
 * command, a file read or edit), the mapping gives that name and input shape, so the card reads the same whoever
 * ran it; `kind` says what sort of call it is when there is no such tool.
 */
export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  kind?: ToolKindHint;
}

/** Starts the events for one hook call: the header and init if this is the session's first, and its status. */
export function begin(line: HookLine, st: IngestState, info: SessionInfo) {
  const out: AgentEvent[] = [];
  // hooks can be installed while a session runs, so whichever call comes first opens the recording
  if (!st.started) {
    st.started = true;
    out.push(
      {
        type: "argus",
        subtype: "header",
        version: PROTOCOL_VERSION,
        session: st.id,
        created: new Date(line.t).toISOString(),
        runtime: "hook",
        provider: info.provider,
        origin: "external",
        ...(info.cwd ? { cwd: info.cwd } : {}),
        ...(line.task ? { task: line.task } : {}),
        ...(line.parent ? { parent: line.parent } : {}),
        // from another machine: where it runs is what that machine's hook said
        ...(line.host
          ? {
              host: line.host,
              ...(line.repo ? { repo: line.repo } : {}),
              ...(line.branch ? { branch: line.branch } : {}),
              ...(line.repository ? { repository: line.repository } : {}),
            }
          : {}),
      },
      {
        type: "system",
        subtype: "init",
        session_id: info.sessionId,
        ...(info.model ? { model: info.model } : {}),
        ...(info.cwd ? { cwd: info.cwd } : {}),
        ...(info.permissionMode ? { permissionMode: info.permissionMode } : {}),
      },
    );
  }
  const status = (state: SessionStatus, asks?: ToolCall) => {
    if (asks && line.ask) {
      st.asks.push(line.ask);
      st.under = "running";
    } else if (state === "closed") st.asks = [];
    else if (st.asks.length) {
      // it still waits for someone, whatever else it gets on with: `askOver` says when it does not
      if (state !== "requires_action") st.under = state;
      if (!asks) return;
    }
    // a second request while it still waits for the first is news
    if (st.status === state && !asks) return;
    st.status = state;
    out.push({
      type: "argus",
      subtype: "session",
      id: st.id,
      state,
      ...(asks ? { asks: { tool: asks.name, input: asks.input, ...(line.ask ? { id: line.ask } : {}) } } : {}),
    });
  };
  return {
    out,
    status,
    /** A new user turn. */
    turn: (text: string) => {
      st.prompt = text;
      out.push({ type: "argus", subtype: "turn", turn: ++st.turn, text });
      status("running");
    },
    /** Work is happening: a session first seen mid-turn has no prompt to show, but its work needs a turn to sit in. */
    working: () => {
      if (!st.turn) out.push({ type: "argus", subtype: "turn", turn: ++st.turn, text: JOINED_TEXT });
      status("running");
    },
  };
}

const scoped = (scope: string | undefined) => (scope ? { parent_tool_use_id: scope } : {});

/** A tool call, as the assistant message the Agent SDK would have sent. `scope` is the sub-agent call it ran inside. */
export function toolUse(call: ToolCall, scope?: string): AgentEvent {
  return {
    type: "assistant",
    message: {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: call.input,
          ...(call.kind ? { kind: call.kind } : {}),
        },
      ],
    },
    ...scoped(scope),
  };
}

/** A tool's result: its text, the structured form if the provider gives one, and whether it failed. */
export function toolResult(
  id: string,
  text: string,
  opts: { structured?: unknown; error?: boolean; scope?: string } = {},
): AgentEvent {
  return {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content: text, ...(opts.error ? { is_error: true } : {}) }],
    },
    ...(opts.structured == null || opts.error ? {} : { tool_use_result: opts.structured }),
    ...scoped(opts.scope),
  };
}

/** The agent's words between or after its calls. */
export function said(text: string, scope?: string): AgentEvent {
  return { type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] }, ...scoped(scope) };
}
