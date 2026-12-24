// A stand-in ACP agent for tests: speaks the protocol on stdin and stdout and plays one scripted turn per prompt.
// It thinks, says something, asks permission to run a command, runs it if allowed, and answers. A prompt with
// "slow" in it waits to be cancelled; "crash" exits mid-turn; "echo" answers with what it was sent and how it is
// set up; "edit" asks to edit a file; "draw" calls Argus's own `present_callout` over MCP, asking first, the way
// Cursor words it. `FAKE_ACP_LOAD=no` is an agent that has forgotten the session it is asked to load.

import { closeSync } from "node:fs";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });
const answers = new Map();
let next = 1000;
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = ++next;
    answers.set(id, resolve);
    send({ id, method, params });
  });
let cancelled = () => {};
const setup = { opened: "", mode: "agent", model: "m1", mcp: null };
const say = (sessionId, text) =>
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const opened = () => ({
  modes: {
    currentModeId: "agent",
    availableModes: [
      { id: "agent", name: "Agent" },
      { id: "plan", name: "Plan" },
    ],
  },
  configOptions: [
    {
      id: "model",
      category: "model",
      type: "select",
      currentValue: setup.model,
      options: [
        { value: "m1", name: "Fake One" },
        { value: "m2", name: "Fake Two" },
      ],
    },
  ],
});
const OPTIONS = [
  { optionId: "yes", name: "Allow", kind: "allow_once" },
  { optionId: "no", name: "Reject", kind: "reject_once" },
];

async function draw(sessionId) {
  const args = { id: "hello", title: "Drawn over MCP", tone: "finding", body: "It works." };
  const toolCallId = `mcp-${++next}`;
  update(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId,
    title: "MCP: tool",
    kind: "other",
    status: "pending",
    rawInput: {},
  });
  const res = await ask("session/request_permission", {
    sessionId,
    toolCall: {
      toolCallId,
      title: "argus-present_callout: present_callout",
      kind: "other",
      content: [{ type: "content", content: { type: "text", text: `\`\`\`json\n${JSON.stringify(args)}\n\`\`\`` } }],
    },
    options: OPTIONS,
  });
  const client = new Client({ name: "fake", version: "1" });
  const headers = Object.fromEntries(setup.mcp.headers.map((h) => [h.name, h.value]));
  await client.connect(new StreamableHTTPClientTransport(new URL(setup.mcp.url), { requestInit: { headers } }));
  const out = await client.callTool({ name: "present_callout", arguments: args });
  update(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId,
    title: "argus: present_callout",
    rawInput: { providerIdentifier: "argus", toolName: "present_callout", args },
    status: "completed",
    rawOutput: { success: !out.isError },
  });
  say(sessionId, `asked: ${res.outcome.optionId}`);
  return "end_turn";
}

async function edit(sessionId) {
  const toolCallId = `edit-${++next}`;
  const res = await ask("session/request_permission", {
    sessionId,
    toolCall: {
      toolCallId,
      title: "Edit a.ts",
      kind: "edit",
      content: [{ type: "diff", path: "a.ts", oldText: "1", newText: "2" }],
    },
    options: OPTIONS,
  });
  update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
  say(sessionId, `edit: ${res.outcome.optionId}`);
  return "end_turn";
}

async function turn(sessionId, prompt) {
  const text = prompt.at(-1)?.text ?? "";
  if (text.includes("echo")) {
    say(sessionId, JSON.stringify({ ...setup, mcp: !!setup.mcp, prompt }));
    return "end_turn";
  }
  if (text.includes("draw")) return draw(sessionId);
  if (text.includes("edit")) return edit(sessionId);
  update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking the folder." } });
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "I'll list " } });
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "the files." } });
  if (text.includes("crash")) process.exit(3);
  // asks, and is gone from the other end of the pipe before it is answered
  if (text.includes("deaf")) {
    void ask("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: "deaf", title: "ls", kind: "execute", rawInput: { command: "ls" } },
      options: OPTIONS,
    });
    setInterval(() => {}, 1000);
    process.stdin.destroy();
    closeSync(0);
    return new Promise(() => {});
  }
  if (text.includes("slow")) {
    await new Promise((r) => {
      cancelled = r;
    });
    return "cancelled";
  }
  const toolCallId = `call\n${next}`;
  update(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId,
    title: "Terminal",
    kind: "execute",
    status: "pending",
    rawInput: {},
  });
  const res = await ask("session/request_permission", {
    sessionId,
    toolCall: { toolCallId, title: "`ls`", kind: "execute", rawInput: { command: "ls" } },
    options: [
      { optionId: "yes", name: "Allow", kind: "allow_once" },
      { optionId: "no", name: "Reject", kind: "reject_once" },
    ],
  });
  if (res?.outcome?.optionId === "yes") {
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "in_progress" });
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      rawOutput: { exitCode: 0, stdout: "note.txt\n", stderr: "" },
    });
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "There is one file: note.txt." },
    });
  } else {
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "failed",
      rawOutput: "Rejected by the user",
    });
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "I did not run it." } });
  }
  return "end_turn";
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined && !m.method) return answers.get(m.id)?.(m.result);
  if (m.method === "initialize")
    return send({
      id: m.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true },
          promptCapabilities: { image: true },
        },
        authMethods: [],
      },
    });
  if (m.method === "session/new") {
    if (process.argv.includes("untrusted"))
      return send({
        id: m.id,
        error: {
          code: -32600,
          message: "Workspace Trust Required: /x is not trusted. Start it with --trust or --yolo",
        },
      });
    if (process.argv.includes("signed-out"))
      return send({ id: m.id, error: { code: -32000, message: "Authentication required" } });
    setup.opened = "new";
    setup.mcp = m.params.mcpServers[0] ?? null;
    return send({ id: m.id, result: { sessionId: "fake-session", ...opened() } });
  }
  if (m.method === "session/load") {
    if (process.env.FAKE_ACP_LOAD === "no")
      return send({ id: m.id, error: { code: -32602, message: "No such session" } });
    setup.opened = `load ${m.params.sessionId}`;
    setup.mcp = m.params.mcpServers[0] ?? null;
    // the history plays back first; whoever loads it already has it
    update(m.params.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Earlier" } });
    say(m.params.sessionId, "Said before.");
    return send({ id: m.id, result: opened() });
  }
  if (m.method === "session/set_mode") {
    setup.mode = m.params.modeId;
    return send({ id: m.id, result: {} });
  }
  if (m.method === "session/set_config_option") {
    setup.model = m.params.value;
    return send({ id: m.id, result: { configOptions: opened().configOptions } });
  }
  if (m.method === "session/cancel") return cancelled();
  if (m.method === "session/prompt") {
    const stopReason = await turn(m.params.sessionId, m.params.prompt);
    return send({ id: m.id, result: { stopReason } });
  }
  if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: "Method not found" } });
});
