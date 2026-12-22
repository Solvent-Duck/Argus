// The Agent Client Protocol's session updates as protocol v2 events, for agents Argus starts itself (bridge
// `runtime/acp.ts`). ACP is one vocabulary for every agent that speaks it, so this is the only mapping they need.
// Shapes follow agentclientprotocol.com and a recorded `cursor-agent acp` session (`fixtures/acp/cursor.jsonl`).
//
// ACP streams what v2 records whole: text and thoughts arrive in chunks, and a tool call arrives empty, then gets
// its title and input, then its status. So chunks are gathered until something else happens, and a call is
// written once it has an input or has started.

import type { AgentEvent, ToolKindHint } from "../events.ts";
import { obj, resultText, said, str, type ToolCall, toolResult, toolUse } from "./shared.ts";

interface AcpCall {
  title: string;
  kind: string;
  input: Record<string, unknown>;
  /** a diff the call carries as content: the file and its text before and after */
  diff?: { path: string; oldText: string | null; newText: string };
  /** text the call carries as content, where a permission request puts an MCP call's arguments */
  text?: string;
  /** the name it was written under, once written */
  name?: string;
  done?: boolean;
}

/** What the translator carries through a session. */
export interface AcpState {
  calls: Record<string, AcpCall>;
  text: string;
  thought: string;
  /** the agent's last words this turn, for the turn's result */
  answer: string;
  plans: number;
}

export const freshAcp = (): AcpState => ({ calls: {}, text: "", thought: "", answer: "", plans: 0 });

/** ACP ids can hold anything, newlines included (Cursor's do); Argus's ids are single tokens. */
export const acpCallId = (id: unknown): string => str(id).replace(/\s+/g, "_");

const HINTS: Record<string, ToolKindHint> = {
  read: "read",
  edit: "edit",
  delete: "edit",
  move: "edit",
  search: "search",
  execute: "execute",
  think: "think",
  fetch: "fetch",
};
const first = (...v: unknown[]): string => v.map(str).find(Boolean) ?? "";

/**
 * A call to an MCP server's tool, under the name Claude Code gives those (`mcp__<server>__<tool>`), so the canvas
 * draws Argus's own tools and the toolkit's entries whoever made the call. ACP has no shape for these: Cursor names
 * the server and tool in the input, and in a permission request, which comes first, in the title.
 */
function mcpTool(c: AcpCall): { name: string; input: Record<string, unknown> } | null {
  const server = str(c.input.providerIdentifier);
  const tool = str(c.input.toolName);
  if (server && tool) return { name: `mcp__${server}__${tool}`, input: obj(c.input.args) };
  const m = /^([\w.-]+)-([\w.]+): \2$/.exec(c.title);
  if (!m || (c.kind && c.kind !== "other")) return null;
  let input: Record<string, unknown> = {};
  try {
    input = obj(JSON.parse((c.text ?? "").replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "")));
  } catch {
    // no arguments to read: the call is still named
  }
  return { name: `mcp__${m[1]}__${m[2]}`, input };
}

/** An ACP call under Claude Code's name and input where there is an equivalent, else its title and a kind hint. */
export function acpTool(id: string, c: AcpCall): ToolCall {
  const i = c.input;
  const mcp = mcpTool(c);
  if (mcp) return { id, ...mcp };
  const path = first(i.path, i.file_path, i.filePath, i.abs_path, c.diff?.path);
  if (c.diff)
    return c.diff.oldText === null
      ? { id, name: "Write", input: { file_path: c.diff.path, content: c.diff.newText } }
      : {
          id,
          name: "Edit",
          input: { file_path: c.diff.path, old_string: c.diff.oldText, new_string: c.diff.newText },
        };
  const command = Array.isArray(i.command) ? i.command.join(" ") : str(i.command);
  if (c.kind === "execute" && command) return { id, name: "Bash", input: { command } };
  if (c.kind === "read" && path) return { id, name: "Read", input: { file_path: path } };
  if (c.kind === "search" && first(i.pattern, i.query))
    return { id, name: "Grep", input: { pattern: first(i.pattern, i.query) } };
  if (c.kind === "fetch" && str(i.url)) return { id, name: "WebFetch", input: { url: str(i.url) } };
  return { id, name: c.title || c.kind || "tool", input: i, kind: HINTS[c.kind] ?? "other" };
}

/** A finished call's output as the text and structured result its Claude Code tool would have given. */
function acpResult(
  name: string,
  raw: unknown,
  content: unknown,
): { text: string; structured?: unknown; error?: boolean } {
  const o = obj(raw);
  if (name === "Bash" && ("stdout" in o || "exitCode" in o)) {
    const out = str(o.stdout);
    const failed = typeof o.exitCode === "number" && o.exitCode !== 0;
    return failed
      ? { text: out || str(o.stderr) || `exit code ${o.exitCode}`, error: true }
      : { text: out, structured: { stdout: out, stderr: str(o.stderr) } };
  }
  if (name === "Read" && typeof o.content === "string")
    return { text: o.content, structured: { file: { content: o.content } } };
  if (raw != null) return { text: resultText(raw) };
  // no raw output: the text the call carries as content
  const parts = (Array.isArray(content) ? content : []).map((p) => str(obj(obj(p).content).text)).filter(Boolean);
  return { text: parts.join("\n") };
}

/** Writes out the text and thoughts gathered so far, thoughts first. */
function flush(st: AcpState): AgentEvent[] {
  const out: AgentEvent[] = [];
  if (st.thought.trim())
    out.push({
      type: "assistant",
      message: { role: "assistant", content: [{ type: "thinking", thinking: st.thought.trim() }] },
    });
  if (st.text.trim()) {
    out.push(said(st.text.trim()));
    st.answer = st.text.trim();
  }
  st.thought = "";
  st.text = "";
  return out;
}

/** The call's `tool_use`, if it is ready to be written and has not been. */
function open(id: string, c: AcpCall, st: AcpState, started: boolean): AgentEvent[] {
  if (c.name || !(started || Object.keys(c.input).length || c.diff)) return [];
  const call = acpTool(id, c);
  c.name = call.name;
  return [...flush(st), toolUse(call)];
}

/** Folds what a `tool_call`, a `tool_call_update` or a permission request says about a call into what is known. */
export function acpCall(st: AcpState, t: Record<string, unknown>): { id: string; call: AcpCall } {
  const id = acpCallId(t.toolCallId);
  let call = st.calls[id];
  if (!call) {
    call = { title: "", kind: "", input: {} };
    st.calls[id] = call;
  }
  if (str(t.title)) call.title = str(t.title);
  if (str(t.kind)) call.kind = str(t.kind);
  if (Object.keys(obj(t.rawInput)).length) call.input = obj(t.rawInput);
  for (const p of Array.isArray(t.content) ? t.content : []) {
    const d = obj(p);
    if (d.type === "content" && str(obj(d.content).text)) call.text = str(obj(d.content).text);
    if (d.type === "diff" && str(d.path))
      call.diff = {
        path: str(d.path),
        oldText: typeof d.oldText === "string" ? d.oldText : null,
        newText: str(d.newText),
      };
  }
  return { id, call };
}

/** The call a permission request is about, written out if it had not been: the request needs a card to sit on. */
export function acpPermission(
  st: AcpState,
  toolCall: Record<string, unknown>,
): { call: ToolCall; events: AgentEvent[] } {
  const { id, call } = acpCall(st, toolCall);
  const events = open(id, call, st, true);
  const tool = acpTool(id, call);
  return { call: { ...tool, name: call.name ?? tool.name }, events };
}

/** The events one `session/update` adds. */
export function acpUpdate(update: Record<string, unknown>, st: AcpState): AgentEvent[] {
  switch (str(update.sessionUpdate)) {
    case "agent_message_chunk":
      st.text += str(obj(update.content).text);
      return [];
    case "agent_thought_chunk":
      st.thought += str(obj(update.content).text);
      return [];
    case "tool_call":
    case "tool_call_update": {
      const { id, call } = acpCall(st, update);
      const status = str(update.status);
      const out = open(id, call, st, !!status && status !== "pending");
      if ((status === "completed" || status === "failed") && call.name && !call.done) {
        call.done = true;
        const r = acpResult(call.name, update.rawOutput, update.content);
        out.push(toolResult(id, r.text, { structured: r.structured, error: r.error || status === "failed" }));
      }
      return out;
    }
    case "plan": {
      const id = `plan-${++st.plans}`;
      const todos = (Array.isArray(update.entries) ? update.entries : []).map((e) => ({
        content: str(obj(e).content),
        status: str(obj(e).status),
      }));
      return [...flush(st), toolUse({ id, name: "TodoWrite", input: { todos } }), toolResult(id, "Plan updated")];
    }
    default:
      // commands, modes, titles: nothing the canvas draws
      return [];
  }
}

/** The end of a turn: what was still gathered, then the result the turn ends with. */
export function acpTurnEnd(stopReason: string, st: AcpState): AgentEvent[] {
  const out = flush(st);
  const ok = stopReason === "end_turn" || stopReason === "cancelled";
  out.push({
    type: "result",
    subtype: ok ? "success" : "error_during_execution",
    result: ok ? st.answer : `The agent stopped early (${stopReason || "no reason given"}).`,
    ...(ok ? {} : { is_error: true }),
  });
  st.answer = "";
  return out;
}
