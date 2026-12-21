// A stand-in ACP agent for tests: speaks the protocol on stdin and stdout and plays one scripted turn per prompt.
// It thinks, says something, asks permission to run a command, runs it if allowed, and answers. A prompt with
// "slow" in it waits to be cancelled; "crash" exits mid-turn.
import { createInterface } from "node:readline";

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

async function turn(sessionId, text) {
  update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking the folder." } });
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "I'll list " } });
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "the files." } });
  if (text.includes("crash")) process.exit(3);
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
    return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  if (m.method === "session/new")
    return send({
      id: m.id,
      result: {
        sessionId: "fake-session",
        models: { currentModelId: "m1", availableModels: [{ modelId: "m1", name: "Fake One" }] },
      },
    });
  if (m.method === "session/cancel") return cancelled();
  if (m.method === "session/prompt") {
    const stopReason = await turn(m.params.sessionId, m.params.prompt.map((p) => p.text).join(" "));
    return send({ id: m.id, result: { stopReason } });
  }
  if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: "Method not found" } });
});
