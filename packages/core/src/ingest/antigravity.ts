// Antigravity's hook payloads (Google's agent: the app, the IDE and the CLI that replaced Gemini CLI, all reading
// `~/.gemini/config/hooks.json`). From https://antigravity.google/docs/hooks. Its fields are camelCase, a turn is an
// "invocation" whose prompt is `lastUserInput`, and a sub-agent is a conversation of its own under
// `rootConversationId`. It has no hook for a permission prompt or for the session ending, and `Stop` carries no
// final message, so a watched Antigravity session shows its calls and when it stops, not its answer.

import type { AgentEvent } from "../events.ts";
import type { HookLine, IngestState } from "../ingest.ts";
import { begin, obj, str, type ToolCall, toolResult, toolUse } from "./shared.ts";

function antigravityTool(call: ToolCall): ToolCall {
  const a = call.input;
  switch (call.name) {
    case "run_command":
      return { ...call, name: "Bash", input: { command: str(a.CommandLine), description: str(a.toolSummary) } };
    case "read_file":
      return { ...call, name: "Read", input: { file_path: str(a.Path) } };
    case "write_file":
      return { ...call, name: "Write", input: { file_path: str(a.Path), content: str(a.Content) } };
    case "edit_file":
      return {
        ...call,
        name: "Edit",
        input: { file_path: str(a.Path), old_string: str(a.Target), new_string: str(a.Replacement) },
      };
    case "search_web":
      return { ...call, name: "WebSearch", input: { query: str(a.query) } };
    case "invoke_subagent":
      return {
        ...call,
        name: "Agent",
        input: { description: str(a.toolSummary) || str(a.Name), prompt: str(a.Prompt) || str(a.Task) },
      };
    case "call_mcp_tool":
      return { ...call, name: `mcp__${str(a.ServerName)}__${str(a.ToolName)}`, input: obj(a.Arguments) };
    default:
      return { ...call, kind: "other" };
  }
}

/** A sub-agent's hooks carry its own conversation; the session is the conversation it descends from. */
export const antigravitySession = (p: Record<string, unknown>): string =>
  str(p.rootConversationId) || str(p.conversationId);

export function antigravityHook(line: HookLine, st: IngestState): AgentEvent[] {
  const p = line.payload;
  const paths = Array.isArray(p.workspacePaths) ? p.workspacePaths : [];
  const s = begin(line, st, {
    provider: "antigravity",
    sessionId: antigravitySession(p),
    cwd: str(p.cwd) || str(paths[0]),
    model: str(p.modelName),
  });

  // a conversation other than the root is a sub-agent: the oldest sub-agent call still waiting for its agent is it
  const own = str(p.conversationId);
  const sub = !!own && own !== antigravitySession(p);
  if (sub && !st.agents[own]) {
    const call = st.agentCalls.shift();
    if (call) st.agents[own] = call;
  }
  const scope = sub ? st.agents[own] : undefined;
  const call = obj(p.toolCall);

  switch (str(p.hookEventName)) {
    case "PreInvocation": {
      if (sub) break;
      // an invocation starts a turn when you said something new, or the last turn had ended
      const prompt = str(p.lastUserInput);
      if (st.status !== "running" || prompt !== st.prompt) s.turn(prompt);
      break;
    }
    case "PreToolUse": {
      s.working();
      const c = antigravityTool({
        id: str(call.id) || `hook-${line.t}`,
        name: str(call.name),
        input: obj(call.args),
      });
      if (c.name === "Agent") st.agentCalls.push(c.id);
      s.out.push(toolUse(c, scope));
      break;
    }
    case "PostToolUse": {
      s.working();
      const id = str(call.id);
      if (!id) break;
      st.agentCalls = st.agentCalls.filter((c) => c !== id);
      const error = str(p.error);
      s.out.push(toolResult(id, error || str(p.result), { error: !!error, scope }));
      break;
    }
    case "Stop": {
      if (sub) break;
      const failed = p.terminationReason === "ERROR";
      s.out.push({
        type: "result",
        subtype: failed ? "error_during_execution" : "success",
        result: failed ? str(p.error) || "Antigravity reported an error." : "",
        ...(failed ? { is_error: true } : {}),
      });
      s.status("idle");
      break;
    }
  }
  return s.out;
}
