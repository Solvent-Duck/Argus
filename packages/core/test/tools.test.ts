import { describe, expect, it } from "vitest";
import { BUILTIN_TOOLS, describeResult, describeTool, patchStats } from "../src/index.ts";

const ok = (text: string, structured?: unknown) => ({ text, structured, isError: false });

describe("tool registry", () => {
  it("gives every built-in a dedicated descriptor", () => {
    for (const name of BUILTIN_TOOLS) {
      const info = describeTool(name, {});
      expect(info.label, name).not.toBe("");
    }
    expect(BUILTIN_TOOLS).toEqual(
      expect.arrayContaining([
        "WebSearch",
        "WebFetch",
        "Read",
        "Grep",
        "Glob",
        "Bash",
        "Write",
        "Edit",
        "TodoWrite",
        "Agent",
        "Task",
        "Skill",
        "AskUserQuestion",
        "ExitPlanMode",
        "ToolSearch",
      ]),
    );
  });

  it("routes searches and reads to their own roles", () => {
    expect(describeTool("WebSearch", { query: "brent" })).toMatchObject({ role: "search", label: "brent" });
    expect(describeTool("Read", { file_path: "/a/b.csv" })).toMatchObject({
      role: "read",
      target: "file:/a/b.csv",
      label: "b.csv",
    });
    expect(describeTool("WebFetch", { url: "https://www.eia.gov/x" })).toMatchObject({
      role: "read",
      label: "eia.gov",
    });
  });

  it("reads search results from structured output before text", () => {
    const r = describeResult(
      "WebSearch",
      {},
      ok("Links: []", { results: [{ tool_use_id: "t", content: [{ title: "T", url: "https://a.com" }] }, "text"] }),
    );
    expect(r.links).toEqual([{ url: "https://a.com", title: "T" }]);
    expect(describeResult("WebSearch", {}, ok('Links: [{"title":"X","url":"https://x.com"}]')).links).toHaveLength(1);
    expect(describeResult("Grep", {}, ok("", { filenames: ["/a.ts", "/b.ts"], numFiles: 2 }))).toMatchObject({
      summary: "2 files",
    });
  });

  it("classifies shell commands and spots background runs", () => {
    expect(describeTool("Bash", { command: "ls" }).kind).toBe("compute");
    expect(describeTool("Bash", { command: "rm -rf x" }).kind).toBe("effect");
    expect(describeResult("Bash", { command: "sleep 9" }, ok("", { backgroundTaskId: "b1" })).summary).toMatch(
      /background/,
    );
    expect(describeResult("Bash", { command: "echo" }, ok("", { stdout: "\nhello\n", stderr: "" })).summary).toBe(
      "hello",
    );
  });

  it("summarizes edits from the structured patch", () => {
    expect(patchStats([{ lines: [" a", "-b", "+c", "+d"] }])).toEqual({ added: 2, removed: 1 });
    expect(
      describeResult("Edit", { file_path: "/x.ts" }, ok("", { structuredPatch: [{ lines: ["-a", "+b"] }] })),
    ).toMatchObject({
      summary: "+1 −1",
      extra: { type: "diff", file: "/x.ts", added: 1, removed: 1 },
    });
    const w = describeTool("Write", { file_path: "/n.md", content: "a\nb\nc" });
    expect(describeResult("Write", { file_path: "/n.md", content: "a…" }, ok("", { type: "create" }), w).summary).toBe(
      "created · +3 −0",
    );
  });

  it("knows todos, questions, plans, skills and sub-agents", () => {
    const todos = [
      { content: "A", status: "completed" },
      { content: "B", status: "pending" },
    ];
    expect(describeTool("TodoWrite", { todos }).extra).toEqual({
      type: "todos",
      items: [
        { text: "A", status: "completed" },
        { text: "B", status: "pending" },
      ],
    });
    expect(describeResult("TodoWrite", { todos }, ok("", { newTodos: todos })).summary).toBe("1 of 2 done");
    const q = { question: "Color?", header: "C", options: [{ label: "R" }, { label: "B" }] };
    expect(describeTool("AskUserQuestion", { questions: [q] })).toMatchObject({
      kind: "question",
      label: "Question · C",
    });
    expect(describeResult("AskUserQuestion", { questions: [q] }, ok("", { answers: { "Color?": "B" } }))).toMatchObject(
      { summary: "B" },
    );
    expect(describeTool("ExitPlanMode", { plan: "1. do it" }).extra).toEqual({ type: "plan", plan: "1. do it" });
    expect(describeTool("Skill", { skill: "argus:setup" })).toMatchObject({ kind: "skill", label: "argus:setup" });
    expect(describeTool("Agent", { subagent_type: "general-purpose", description: "dig" })).toMatchObject({
      kind: "agent",
      label: "general-purpose: dig",
    });
    expect(describeResult("Agent", {}, ok("", { status: "async_launched" })).summary).toMatch(/background/);
    expect(describeTool("ToolSearch", { query: "select:ExitPlanMode" }).label).toBe("Loaded ExitPlanMode");
  });

  it("gives MCP tools and connectors the integration card, and unknown tools a plain one", () => {
    expect(describeTool("mcp__claude_ai_Linear__create_issue", { title: "Bug" })).toMatchObject({
      role: "call",
      kind: "integration",
      server: "claude_ai_Linear",
      label: "create issue",
      detail: "title: Bug",
    });
    expect(describeTool("SomethingNew", { a: 1 })).toMatchObject({
      role: "call",
      kind: "compute",
      label: "SomethingNew",
    });
  });

  it("keeps error results short", () => {
    expect(
      describeResult("Bash", { command: "x" }, { text: "boom\nmore", structured: undefined, isError: true }).summary,
    ).toBe("boom");
  });
});
