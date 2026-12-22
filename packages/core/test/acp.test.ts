import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  acpCallId,
  acpPermission,
  acpTurnEnd,
  acpUpdate,
  apply,
  freshAcp,
  freshState,
} from "../src/index.ts";

// the updates of a real `cursor-agent acp` turn
const updates = readFileSync(fileURLToPath(new URL("../../../fixtures/acp/cursor.jsonl", import.meta.url)), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Record<string, unknown>);

function run(list: Record<string, unknown>[], stop = "end_turn") {
  const st = freshAcp();
  const events: AgentEvent[] = [
    { type: "argus", subtype: "turn", turn: 1, text: "Read note.txt and run ls" },
    ...list.flatMap((u) => acpUpdate(u, st)),
    ...acpTurnEnd(stop, st),
  ];
  const S = freshState();
  for (const e of events) apply(S, e);
  return { events, S, st };
}
const uses = (evs: AgentEvent[]) =>
  evs.flatMap((e) => {
    const content = (e as { message?: { content?: { type: string; id?: string; name?: string }[] } }).message?.content;
    return (Array.isArray(content) ? content : []).filter((b) => b.type === "tool_use");
  });

describe("ACP session updates", () => {
  const { events, S } = run(updates);

  it("writes a call once, when it has its input, under Claude Code's name", () => {
    expect(uses(events).map((b) => b.name)).toEqual(["Read", "Bash"]);
    // Cursor's ids hold a newline; Argus's are single tokens
    expect(uses(events).map((b) => b.id)).toEqual(["call-c328-0_fc_0f26_0", "call-c328-1_fc_0f26_1"]);
    expect(acpCallId("a\nb")).toBe("a_b");
  });

  it("draws like a session the Agent SDK ran: the read, the command with its output, and the answer", () => {
    expect(S.sources).toHaveLength(1);
    const [bash] = [...S.workById.values()];
    expect(bash).toMatchObject({ tool: "Bash", label: "ls", status: "done", out: "note.txt" });
    expect(S.chat.at(-1)).toMatchObject({ kind: "answer", text: "argus hook check" });
    expect(S.phase).toBe("done");
  });

  it("gathers streamed text into whole messages, in order with the calls", () => {
    const kinds = events
      .filter((e) => e.type === "assistant")
      .map((e) => (e as { message: { content: { type: string }[] } }).message.content[0]?.type);
    expect(kinds).toEqual(["thinking", "text", "tool_use", "tool_use", "thinking", "text"]);
    expect(S.thoughts.length).toBeGreaterThan(0);
  });

  it("ends the turn with the agent's last words, or with why it stopped early", () => {
    expect(events.at(-1)).toMatchObject({ type: "result", subtype: "success", result: "argus hook check" });
    expect(run(updates.slice(0, 6), "cancelled").events.at(-1)).toMatchObject({ subtype: "success" });
    expect(run([], "max_tokens").events.at(-1)).toMatchObject({ is_error: true });
  });

  it("draws an edit from the diff the call carries, a failed command, and a plan", () => {
    const { S: T } = run([
      {
        sessionUpdate: "plan",
        entries: [
          { content: "Fix the total", priority: "high", status: "in_progress" },
          { content: "Run the tests", priority: "medium", status: "pending" },
        ],
      },
      {
        sessionUpdate: "tool_call",
        toolCallId: "e1",
        title: "Edit cart.ts",
        kind: "edit",
        status: "in_progress",
        content: [{ type: "diff", path: "/home/user/shop/src/cart.ts", oldText: "a - b", newText: "a + b" }],
      },
      { sessionUpdate: "tool_call_update", toolCallId: "e1", status: "completed" },
      {
        sessionUpdate: "tool_call",
        toolCallId: "x1",
        title: "`npm test`",
        kind: "execute",
        rawInput: { command: "npm test" },
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "x1",
        status: "completed",
        rawOutput: { exitCode: 1, stdout: "FAIL cart" },
      },
      { sessionUpdate: "tool_call", toolCallId: "d1", title: "Delete old.ts", kind: "delete", status: "in_progress" },
    ]);
    expect([...T.workById.values()].map((w) => `${w.tool}:${w.label}:${w.status}`)).toEqual([
      "TodoWrite:Plan:done",
      "Edit:Edit cart.ts:done",
      "Bash:npm test:failed",
      // its result never came, and the turn is over: it is not still running
      "Delete old.ts:Delete old.ts:done",
    ]);
    expect([...T.workById.values()].at(-1)).toMatchObject({ kind: "effect" });
  });

  it("writes the call a permission request is about before asking, so the request has a card", () => {
    const st = freshAcp();
    acpUpdate(
      {
        sessionUpdate: "tool_call",
        toolCallId: "p1",
        title: "Terminal",
        kind: "execute",
        status: "pending",
        rawInput: {},
      },
      st,
    );
    const asked = acpPermission(st, { toolCallId: "p1", title: "`rm -r build`", rawInput: { command: "rm -r build" } });
    expect(asked.call).toMatchObject({ id: "p1", name: "Bash", input: { command: "rm -r build" } });
    expect(uses(asked.events)).toHaveLength(1);
    // and only once
    expect(acpUpdate({ sessionUpdate: "tool_call_update", toolCallId: "p1", status: "in_progress" }, st)).toEqual([]);
  });

  it("names an MCP server's tool as Claude Code does, from a permission request or from the call", () => {
    const args = { id: "a", title: "Tools work", tone: "finding" };
    const asked = {
      toolCallId: "m1",
      title: "argus-present_callout: present_callout",
      kind: "other",
      content: [{ type: "content", content: { type: "text", text: `\`\`\`json\n${JSON.stringify(args)}\n\`\`\`` } }],
    };
    expect(acpPermission(freshAcp(), asked).call).toMatchObject({ name: "mcp__argus__present_callout", input: args });
    const called = {
      sessionUpdate: "tool_call_update",
      toolCallId: "m2",
      title: "linear: create_issue",
      rawInput: { providerIdentifier: "linear", toolName: "create_issue", args: { title: "Bug" } },
    };
    expect(uses(acpUpdate(called, freshAcp()))).toMatchObject([
      { name: "mcp__linear__create_issue", input: { title: "Bug" } },
    ]);
    // a command that is only worded like one stays a command
    const shell = { ...asked, kind: "execute", rawInput: { command: "ls" } };
    expect(acpPermission(freshAcp(), shell).call.name).toBe("Bash");
  });
});
