import { describe, expect, it } from "vitest";
import { apply, figureTrace, freshState, stanceTally } from "../src/index.ts";
import { sampleRun } from "./fixture.ts";

const final = () => {
  const S = freshState();
  for (const ev of sampleRun()) apply(S, ev);
  return S;
};

describe("adapter on the sample run", () => {
  const S = final();

  it("finishes with an answer", () => {
    expect(S.phase).toBe("done");
    expect(S.prompt).toMatch(/oil and gas/i);
    expect(S.chat.at(-1)?.kind).toBe("answer");
    const last = S.chat.at(-1);
    expect(last && "text" in last ? last.text : "").not.toMatch(/\[\[(axis|fig):/);
  });

  it("records every search, source, claim and figure", () => {
    expect(S.queries.length).toBeGreaterThan(0);
    expect(S.queries.every((q) => q.status === "done")).toBe(true);
    expect(S.sources.filter((s) => s.read).length).toBeGreaterThan(0);
    expect(S.axes.length).toBeGreaterThan(0);
    expect(S.axes.length).toBeLessThanOrEqual(4);
    expect(S.figures.length).toBeGreaterThan(0);
    expect(S.figures.length).toBeLessThanOrEqual(6);
  });

  it("tallies stances per claim", () => {
    for (const a of S.axes) {
      const t = stanceTally(S, a.text);
      expect(t.n).toBe(t.counts.support + t.counts.dispute + t.counts.mixed);
      expect(t.independent).toBeLessThanOrEqual(t.n);
    }
  });

  it("traces every figure to something the agent saw", () => {
    for (const f of S.figures) expect(figureTrace(S, f).level).not.toBe("untraced");
  });
});

describe("adapter edge cases", () => {
  it("marks untraced figures", () => {
    const S = freshState();
    apply(S, {
      type: "assistant",
      message: { content: [{ type: "text", text: "[[fig: X | 1 | https://nowhere.example]]" }] },
    });
    const f = S.figures[0];
    expect(f && figureTrace(S, f).level).toBe("untraced");
  });

  it("classifies shell writes as effects and plain commands as computation", () => {
    const S = freshState();
    apply(S, {
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", id: "a", name: "Bash", input: { command: "python3 -c 'print(1)'" } },
          { type: "tool_use", id: "b", name: "Bash", input: { command: "echo hi > out.txt" } },
          { type: "tool_use", id: "c", name: "Bash", input: { command: "ls 2>/dev/null" } },
        ],
      },
    });
    expect(S.work.map((w) => w.kind)).toEqual(["compute", "effect", "compute"]);
  });

  it("surfaces errored results", () => {
    const S = freshState();
    apply(S, { type: "result", subtype: "error", is_error: true, result: "boom" });
    expect(S.error).toBe("boom");
    expect(S.phase).toBe("done");
  });

  it("ignores tool results it never saw a call for", () => {
    const S = freshState();
    apply(S, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "nope", content: "x" }] } });
    expect(S.queries).toHaveLength(0);
  });

  it("notes refused writes, spent budgets and messages waiting for a free slot in the chat", () => {
    const S = freshState();
    apply(S, { type: "argus", subtype: "queued", id: "a.h1", text: "Go", reason: "capacity", _t: 1 });
    apply(S, { type: "argus", subtype: "conflict", file: "notes.md", other: "Researcher", kind: "stale_write", _t: 2 });
    apply(S, { type: "argus", subtype: "budget", spentUsd: 0.25, budgetUsd: 0.1, _t: 3 });
    expect(S.chat[0]).toMatchObject({ kind: "queued", reason: "capacity" });
    expect(S.chat[1]).toMatchObject({
      kind: "marker",
      text: "Didn't overwrite notes.md: Researcher changed it after this agent last read it",
    });
    expect(S.chat[2]).toMatchObject({
      kind: "marker",
      text: expect.stringContaining("Spent $0.25 of its $0.10 budget"),
    });
  });
});
