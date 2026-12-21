// Claude Code's hook payloads as protocol v2 events. Its tool names and results are the ones the adapter already
// knows, so a call becomes the same `tool_use` and `tool_result` messages the Agent SDK would have sent.
// Field names follow https://code.claude.com/docs/en/hooks.

import { type AgentEvent, PROTOCOL_VERSION, type SessionStatus } from "../events.ts";
import type { HookLine, IngestState } from "../ingest.ts";

/** The turn a session gets when Argus first sees it mid-turn, with no prompt to show. */
export const JOINED_TEXT = "(already running when Argus first saw it)";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** A tool's structured result as the text a `tool_result` block carries. */
function resultText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v == null) return "";
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export function claudeHook(line: HookLine, st: IngestState): AgentEvent[] {
  const p = line.payload;
  const out: AgentEvent[] = [];
  const status = (state: SessionStatus) => {
    if (st.status === state) return;
    st.status = state;
    out.push({ type: "argus", subtype: "session", id: st.id, state });
  };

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
        provider: "claude",
        origin: "external",
        ...(str(p.cwd) ? { cwd: str(p.cwd) } : {}),
        ...(line.task ? { task: line.task } : {}),
        ...(line.parent ? { parent: line.parent } : {}),
      },
      {
        type: "system",
        subtype: "init",
        session_id: str(p.session_id),
        ...(str(p.model) ? { model: str(p.model) } : {}),
        ...(str(p.cwd) ? { cwd: str(p.cwd) } : {}),
        ...(str(p.permission_mode) ? { permissionMode: str(p.permission_mode) } : {}),
      },
    );
  }

  // a call made inside a sub-agent belongs to the `Agent` call that started it
  const scope = st.agents[str(p.agent_id)];
  const inScope = scope ? { parent_tool_use_id: scope } : {};
  /** A session first seen mid-turn has no prompt to show; its work still needs a turn to sit in. */
  const working = () => {
    if (!st.turn) out.push({ type: "argus", subtype: "turn", turn: ++st.turn, text: JOINED_TEXT });
    status("running");
  };

  switch (str(p.hook_event_name)) {
    case "UserPromptSubmit":
      out.push({ type: "argus", subtype: "turn", turn: ++st.turn, text: str(p.prompt) });
      status("running");
      break;
    case "PreToolUse": {
      working();
      const id = str(p.tool_use_id) || `hook-${line.t}`;
      const name = str(p.tool_name);
      if (name === "Agent" || name === "Task") st.agentCalls.push(id);
      out.push({
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id, name, input: (p.tool_input ?? {}) as Record<string, unknown> }],
        },
        ...inScope,
      });
      break;
    }
    case "PostToolUse":
    case "PostToolUseFailure": {
      working();
      const failed = p.hook_event_name === "PostToolUseFailure";
      const id = str(p.tool_use_id);
      if (!id) break;
      st.agentCalls = st.agentCalls.filter((c) => c !== id);
      out.push({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: id,
              content: failed ? str(p.error) : resultText(p.tool_response),
              ...(failed ? { is_error: true } : {}),
            },
          ],
        },
        ...(failed || p.tool_response == null ? {} : { tool_use_result: p.tool_response }),
        ...inScope,
      });
      break;
    }
    case "SubagentStart": {
      // the hook names the agent, not the call that started it: the oldest call still waiting for its agent is it
      const call = st.agentCalls.shift();
      if (call && str(p.agent_id)) st.agents[str(p.agent_id)] = call;
      break;
    }
    case "PermissionRequest":
      status("requires_action");
      break;
    case "Notification":
      if (p.notification_type === "permission_prompt") status("requires_action");
      break;
    case "Stop":
      out.push({ type: "result", subtype: "success", result: str(p.last_assistant_message) });
      status("idle");
      break;
    case "SessionEnd":
      status("closed");
      break;
  }
  return out;
}
