import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type AgentEvent, DIGEST_STEPS, digest, freshDigest, parseJsonl } from "../src/index.ts";

const turn = (text: string): AgentEvent => ({ type: "argus", subtype: "turn", turn: 1, text }) as AgentEvent;
const use = (id: string, name: string, input: Record<string, unknown>, over = {}): AgentEvent =>
  ({
    type: "assistant",
    message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
    ...over,
  }) as AgentEvent;
const done = (id: string, is_error = false): AgentEvent =>
  ({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "", is_error }] },
  }) as AgentEvent;
const says = (text: string): AgentEvent =>
  ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }) as AgentEvent;
const fold = (...list: AgentEvent[]) => list.reduce(digest, freshDigest());

describe("a session's digest", () => {
  it("says what was asked, what it did and how each step went, and what it last said", () => {
    const d = fold(
      turn("<system-reminder>a</system-reminder>\nFix the cart\nplease"),
      says("I'll look."),
      use("1", "Bash", { command: "npm test" }),
      done("1", true),
      use("2", "Edit", { file_path: "/a/cart.ts", old_string: "a", new_string: "b" }),
    );
    expect(d.asked).toBe("Fix the cart\nplease");
    expect(d.steps).toEqual([
      { id: "1", label: "npm test", status: "failed" },
      { id: "2", label: expect.stringContaining("cart.ts"), status: "running" },
    ]);
    expect(d).toMatchObject({ said: "I'll look.", finished: false });
    digest(d, { type: "result", subtype: "success", result: "The total is right." } as AgentEvent);
    expect(d).toMatchObject({ said: "The total is right.", finished: true });
    expect(d.steps[1]?.status).toBe("done");
    // an event in place of a prompt leaves the question as it was
    digest(d, turn("<side-sessions-event>x</side-sessions-event>"));
    expect(d.asked).toBe("Fix the cart\nplease");
  });

  it("keeps the plan, and what it is waiting for until that is answered", () => {
    const d = fold(
      turn("Go"),
      use("1", "TodoWrite", {
        todos: [
          { content: "Read", status: "completed" },
          { content: "Write", status: "pending" },
        ],
      }),
      {
        type: "argus",
        subtype: "control_request",
        id: "lead.c1",
        kind: "permission",
        tool: "Bash",
        input: { command: "rm x" },
      } as AgentEvent,
      { type: "argus", subtype: "control_request", id: "lead.c2", kind: "question" } as AgentEvent,
    );
    expect(d.plan.map((p) => p.status)).toEqual(["completed", "pending"]);
    // a plan is not a step
    expect(d.count).toBe(0);
    expect(d.waiting.map((w) => w.text)).toEqual(["Asks before: rm x", "Asks you a question"]);
    // a watched session says what it waits for with its status, until that changes
    const status = (state: string, asks?: object) =>
      ({ type: "argus", subtype: "session", id: "s", state, ...(asks ? { asks } : {}) }) as never;
    const w = freshDigest();
    digest(w, status("requires_action", { tool: "Bash", input: { command: "rm y" } }));
    expect(w.waiting.map((x) => x.text)).toEqual(["Asks before: rm y"]);
    // all of it, to read before answering
    expect(w.waiting[0]?.control).toMatchObject({ kind: "permission", tool: "Bash", input: { command: "rm y" } });
    digest(w, status("running"));
    expect(w.waiting).toEqual([]);
    digest(d, { type: "argus", subtype: "control_response", id: "lead.c1", response: {} } as unknown as AgentEvent);
    expect(d.waiting.map((w) => w.id)).toEqual(["lead.c2"]);
  });

  it("keeps only the last steps, counts them all, and leaves a sub-agent's to the call that started it", () => {
    const d = fold(...Array.from({ length: 30 }, (_, i) => use(`s${i}`, "Bash", { command: `echo ${i}` })));
    expect(d.count).toBe(30);
    expect(d.steps).toHaveLength(DIGEST_STEPS);
    expect(d.steps.at(-1)?.id).toBe("s29");
    digest(d, use("sub", "Bash", { command: "ls" }, { parent_tool_use_id: "s29" }));
    expect(d.count).toBe(30);
  });

  it("reads a whole recording", () => {
    const file = fileURLToPath(new URL("../../../fixtures/runs/sample-oil-gas.jsonl", import.meta.url));
    const d = parseJsonl(readFileSync(file, "utf8")).reduce(digest, freshDigest());
    expect(d.finished).toBe(true);
    expect(d.count).toBeGreaterThan(5);
    expect(d.said.length).toBeGreaterThan(50);
  });
});
