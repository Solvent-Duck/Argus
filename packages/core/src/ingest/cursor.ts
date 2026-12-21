// Cursor's hook payloads (the IDE agent and `cursor-agent`). From the hooks reference cursor.com/docs/hooks now
// redirects to, and checked against a real `cursor-agent -p` run (2026.08), which reports `sessionStart`, each
// `postToolUse` and `sessionEnd` but no prompt, response or stop: a headless session has its calls and how it
// ended, not what was asked or answered.
//
// Only hooks that report are used. Cursor's "before" hooks on tools decide whether the call may run, and one that
// answers with nothing blocks it, while answering "allow" could approve what the user would have been asked about.
// So a call is seen when it finishes (`postToolUse` carries the call and its result together), and Argus cannot
// show a Cursor session waiting on a permission.

import type { AgentEvent } from "../events.ts";
import type { HookLine, IngestState } from "../ingest.ts";
import { begin, obj, said, str, type ToolCall, toolResult, toolUse } from "./shared.ts";

const first = (...v: unknown[]): string => v.map(str).find(Boolean) ?? "";

function cursorTool(call: ToolCall): ToolCall {
  const i = call.input;
  switch (call.name) {
    case "Shell":
      return { ...call, name: "Bash", input: { command: str(i.command), description: str(i.description) } };
    case "Read":
      return { ...call, input: { ...i, file_path: first(i.file_path, i.path, i.target_file) } };
    case "Write":
      return {
        ...call,
        input: { ...i, file_path: first(i.file_path, i.path), content: first(i.content, i.contents) },
      };
    case "Grep":
      return { ...call, input: { ...i, pattern: first(i.pattern, i.query) } };
    case "Task":
      return {
        ...call,
        name: "Agent",
        input: { description: str(i.description), prompt: str(i.prompt), subagent_type: str(i.subagent_type) },
      };
    case "Delete":
      return { ...call, kind: "edit" };
    default:
      return { ...call, kind: "other" };
  }
}

/**
 * `tool_output` is JSON written as a string: a shell's is `{output, exitCode}`, a read's `{file_path,
 * content_length}`. Returned as the text and structured result the matching Claude Code tool would have given.
 */
function result(call: ToolCall, output: string): { text: string; structured?: unknown; error?: boolean } {
  let o: Record<string, unknown>;
  try {
    o = obj(JSON.parse(output));
  } catch {
    return { text: output };
  }
  if (call.name === "Bash") {
    const text = first(o.output, o.stdout);
    const failed = typeof o.exitCode === "number" && o.exitCode !== 0;
    return failed ? { text: text || `exit code ${o.exitCode}`, error: true } : { text, structured: { stdout: text } };
  }
  if (call.name === "Read" && typeof o.content_length === "number") return { text: `${o.content_length} characters` };
  return { text: output, structured: o };
}

/** A turn that was still running ends with a result, so the session reads as finished. */
function finish(failed: boolean): AgentEvent {
  return {
    type: "result",
    subtype: failed ? "error_during_execution" : "success",
    result: failed ? "Cursor reported an error." : "",
    ...(failed ? { is_error: true } : {}),
  };
}

export const cursorSession = (p: Record<string, unknown>): string => first(p.conversation_id, p.session_id);

export function cursorHook(line: HookLine, st: IngestState): AgentEvent[] {
  const p = line.payload;
  const roots = Array.isArray(p.workspace_roots) ? p.workspace_roots : [];
  const s = begin(line, st, {
    provider: "cursor",
    sessionId: cursorSession(p),
    cwd: first(p.cwd, roots[0]),
    model: str(p.model),
  });

  switch (str(p.hook_event_name)) {
    case "beforeSubmitPrompt":
      s.turn(str(p.prompt));
      break;
    case "postToolUse":
    case "postToolUseFailure": {
      s.working();
      const failed = p.hook_event_name === "postToolUseFailure";
      const call = cursorTool({
        id: str(p.tool_use_id) || `hook-${line.t}`,
        name: str(p.tool_name),
        input: obj(p.tool_input),
      });
      const r = failed ? { text: str(p.error_message), error: true } : result(call, str(p.tool_output));
      s.out.push(toolUse(call), toolResult(call.id, r.text, { structured: r.structured, error: r.error }));
      break;
    }
    case "afterAgentResponse":
      s.working();
      if (str(p.text)) s.out.push(said(str(p.text)));
      break;
    case "stop":
      s.out.push(finish(p.status === "error"));
      s.status("idle");
      break;
    case "sessionEnd":
      // a headless run has no `stop`: the session ending is the turn ending
      if (st.status === "running") s.out.push(finish(p.final_status === "error"));
      s.status("closed");
      break;
  }
  return s.out;
}
