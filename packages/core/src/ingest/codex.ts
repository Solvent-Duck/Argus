// Codex's hook payloads. Codex took Claude Code's hook events and fields (`session_id`, `tool_name`,
// `tool_use_id`, `tool_response`, `last_assistant_message`), and reports a shell command as `Bash` with
// `tool_input.command`, so only its own tools need translating. Its session id on a sub-agent's hooks is the
// parent's, so sub-agents nest the same way. From https://learn.chatgpt.com/docs/hooks and codex-cli 0.136.

import { claudeShaped } from "./claude.ts";
import { obj, str, type ToolCall } from "./shared.ts";

function codexTool(call: ToolCall): ToolCall {
  const i = call.input;
  switch (call.name) {
    case "spawn_agent": {
      const prompt = str(i.prompt) || str(i.message);
      return {
        ...call,
        name: "Agent",
        input: { description: prompt.split("\n")[0]?.slice(0, 80) ?? "", prompt, subagent_type: str(i.agent_type) },
      };
    }
    case "update_plan":
      return {
        ...call,
        name: "TodoWrite",
        input: {
          todos: (Array.isArray(i.plan) ? i.plan : []).map((x) => ({
            content: str(obj(x).step),
            status: str(obj(x).status),
          })),
        },
      };
    default:
      // `Bash`, `apply_patch` (which the tool registry draws as an edit) and MCP tools (`mcp__server__tool`) pass as they are
      return call;
  }
}

export const codexHook = claudeShaped("codex", codexTool);
