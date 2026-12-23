// Claude Code's hook payloads as protocol v2 events. Its tool names and results are the ones the adapter already
// knows, so a call becomes the same `tool_use` and `tool_result` messages the Agent SDK would have sent.
// Field names follow https://code.claude.com/docs/en/hooks.
//
// Codex's hooks use the same event names and fields, so its mapping (`codex.ts`) is this one with its own tools.

import type { AgentEvent } from "../events.ts";
import type { HookLine, IngestState } from "../ingest.ts";
import { begin, resultText, str, type ToolCall, toolResult, toolUse } from "./shared.ts";

/** Maps hook payloads of Claude Code's shape. `tool` turns the provider's tool call into Argus's terms. */
export function claudeShaped(provider: string, tool: (call: ToolCall) => ToolCall = (c) => c) {
  return (line: HookLine, st: IngestState): AgentEvent[] => {
    const p = line.payload;
    const named = () =>
      tool({
        id: str(p.tool_use_id) || `hook-${line.t}`,
        name: str(p.tool_name),
        input: (p.tool_input ?? {}) as Record<string, unknown>,
      });
    const s = begin(line, st, {
      provider,
      sessionId: str(p.session_id),
      cwd: str(p.cwd),
      model: str(p.model),
      permissionMode: str(p.permission_mode),
    });
    // a call made inside a sub-agent belongs to the `Agent` call that started it
    const scope = st.agents[str(p.agent_id)];

    switch (str(p.hook_event_name)) {
      case "UserPromptSubmit":
        s.turn(str(p.prompt));
        break;
      case "PreToolUse": {
        s.working();
        const call = named();
        if (call.name === "Agent" || call.name === "Task") st.agentCalls.push(call.id);
        s.out.push(toolUse(call, scope));
        break;
      }
      case "PostToolUse":
      case "PostToolUseFailure": {
        s.working();
        const failed = p.hook_event_name === "PostToolUseFailure";
        const id = str(p.tool_use_id);
        if (!id) break;
        st.agentCalls = st.agentCalls.filter((c) => c !== id);
        s.out.push(
          toolResult(id, failed ? str(p.error) : resultText(p.tool_response), {
            structured: p.tool_response,
            error: failed,
            scope,
          }),
        );
        break;
      }
      case "SubagentStart": {
        // the hook names the agent, not the call that started it: the oldest call still waiting for its agent is it
        const call = st.agentCalls.shift();
        if (call && str(p.agent_id)) st.agents[str(p.agent_id)] = call;
        break;
      }
      case "PermissionRequest":
        s.status("requires_action", p.tool_name ? named() : undefined);
        break;
      case "Notification":
        if (p.notification_type === "permission_prompt") s.status("requires_action");
        break;
      case "Stop":
        s.out.push({ type: "result", subtype: "success", result: str(p.last_assistant_message) });
        s.status("idle");
        break;
      case "SessionEnd":
        s.status("closed");
        break;
    }
    return s.out;
  };
}

export const claudeHook = claudeShaped("claude");
