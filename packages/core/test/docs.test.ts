import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  addedIn,
  type DocTouch,
  docMarks,
  docRuns,
  docText,
  draftInput,
  freshDocs,
  isSecretFile,
  logDocs,
  partialJson,
  pathIn,
  typeOut,
} from "../src/index.ts";

const at = { cwd: "/w/shop/.claude/worktrees/a", repo: "/w/shop" };
const use = (id: string, name: string, input: unknown, _t = 0): AgentEvent =>
  ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] }, _t }) as AgentEvent;
const answer = (id: string, content = "", structured?: unknown, is_error = false): AgentEvent =>
  ({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] },
    tool_use_result: structured,
    _t: 9,
  }) as AgentEvent;
const log = (...events: AgentEvent[]) => events.reduce(logDocs, freshDocs(at));

describe("which documents a session touched", () => {
  it("places a file in its repository, whichever checkout it is in", () => {
    expect(pathIn("/w/shop/docs/plan.md", at)).toBe("docs/plan.md");
    expect(pathIn("/w/shop/.claude/worktrees/a/docs/plan.md", at)).toBe("docs/plan.md");
    expect(pathIn("docs/../plan.md", at)).toBe("plan.md");
    expect(pathIn("/etc/hosts", at)).toBeNull();
    expect(pathIn("/w/shop/../other/a.md", at)).toBeNull();
    expect(pathIn("/w/shopping/a.md", at)).toBeNull();
  });

  it("leaves out files that hold secrets", () => {
    for (const f of [".env", "a/.env.local", "certs/x.pem", ".ssh/id_ed25519"]) expect(isSecretFile(f)).toBe(true);
    for (const f of [".env.example", "env.ts", "docs/keys.md"]) expect(isSecretFile(f)).toBe(false);
    expect(log(use("a", "Write", { file_path: "/w/shop/.env", content: "KEY=1" })).touches).toEqual([]);
  });

  it("keeps the last touch of each, with what a file held before", () => {
    const l = log(
      use("a", "Read", { file_path: "/w/shop/plan.md" }),
      answer("a"),
      use("b", "Edit", { file_path: "/w/shop/plan.md", old_string: "two", new_string: "2" }, 5),
      answer("b", "", { originalFile: "one\ntwo" }),
    );
    expect(l.touches).toHaveLength(1);
    expect(l.touches[0]).toMatchObject({ file: "plan.md", act: "write", status: "done", was: "one\ntwo" });
    expect(docText(l.touches[0] as DocTouch)).toEqual({ before: "one\ntwo", after: "one\n2" });
    expect(docMarks(l, 1000)).toEqual([{ file: "plan.md", act: "write", call: "b", t: 1005 }]);
  });

  it("knows a ticket by the name people use, from what the tracker said", () => {
    const id = "11111111-2222-3333-4444-555555555555";
    const found = JSON.stringify({
      id,
      identifier: "ARG-61",
      title: "Plan",
      description: "old",
      url: "https://x.test/61",
    });
    const l = log(
      use("a", "mcp__linear__RetrieveEntities", { entities: [{ type: "Issue", id }] }),
      answer("a", found),
      use("b", "mcp__plugin_design_linear__UpdateIssue", { issue: { id }, description: "new" }),
    );
    expect(l.touches).toHaveLength(1);
    expect(l.touches[0]).toMatchObject({
      ticket: "ARG-61",
      title: "Plan",
      was: "old",
      whole: "new",
      status: "running",
    });
    expect(docMarks(l, 0)[0]).toMatchObject({ ticket: "ARG-61", open: true, url: "https://x.test/61" });
  });

  it("names a ticket the call makes once it is made", () => {
    const made = use("a", "mcp__linear__save_issue", { title: "New", description: "text" });
    expect(docMarks(log(made), 0)).toEqual([]);
    const l = log(made, answer("a", '{"id":"ARG-70","title":"New","url":"https://x.test/70"}'));
    expect(docMarks(l, 0)).toMatchObject([{ ticket: "ARG-70", title: "New" }]);
  });

  it("reads the files of a patch", () => {
    const command =
      "*** Begin Patch\n*** Update File: docs/plan.md\n@@\n a\n-b\n+c\n*** Add File: new.md\n+hello\n*** End Patch";
    const [plan, fresh] = log(use("a", "apply_patch", { command })).touches;
    expect(plan).toMatchObject({ file: "docs/plan.md", edits: [{ before: "a\nb", after: "a\nc" }] });
    expect(fresh).toMatchObject({ file: "new.md", whole: "hello" });
  });
});

describe("a document as it changes", () => {
  const edit = (status: "running" | "done") => ({
    file: "a.md",
    call: "c",
    act: "write" as const,
    status,
    t: 0,
    edits: [{ before: "two", after: "2" }],
  });
  it("puts an edit in the text around it, before or after it landed", () => {
    expect(docText(edit("running"), "one\ntwo")).toEqual({ before: "one\ntwo", after: "one\n2" });
    expect(docText(edit("done"), "one\n2")).toEqual({ before: "one\ntwo", after: "one\n2" });
    expect(docText(edit("done"), "all else")).toEqual({ before: "two", after: "2", part: true });
  });

  it("says what stayed, what went and what is new", () => {
    expect(docRuns({ before: "a\nb\nc", after: "a\nB\nc" })).toEqual([
      { op: "same", text: "a" },
      { op: "del", text: "b" },
      { op: "add", text: "B" },
      { op: "same", text: "c" },
    ]);
  });

  it("does not strike out what the typing has not reached", () => {
    const runs = docRuns({ before: "a\nb\nc", after: "a\nne" }, true);
    expect(runs.filter((r) => r.op === "add")).toEqual([{ op: "add", text: "ne", caret: true }]);
    expect(runs.at(-1)).toMatchObject({ op: "same" });
  });

  it("types new text out, and all of it is there at the end", () => {
    const runs = docRuns({ before: "a\nb", after: "a\nhello" });
    expect(typeOut(runs, 2)).toContainEqual({ op: "add", text: "he", caret: true });
    expect(typeOut(runs, addedIn(runs))).toEqual(runs);
  });
});

describe("a call still being typed", () => {
  it("reads as far as it goes, wherever it is cut", () => {
    const whole = { id: "ARG-61", description: 'a "b"\n\u00e9', n: [1, { x: true }] };
    const json = JSON.stringify(whole);
    for (let i = 1; i <= json.length; i++) expect(partialJson(json.slice(0, i))).not.toBeNull();
    expect(partialJson(json)).toEqual(whole);
    expect(partialJson('{"a":"x\\')).toEqual({ a: "x" });
  });

  it("waits until it says which document", () => {
    expect(draftInput("Write", '{"file_path":"/w/pl')).toBeNull();
    expect(draftInput("Write", '{"file_path":"/w/plan.md","content":"He')).toMatchObject({ content: "He" });
    expect(draftInput("Bash", '{"command":"ls')).toBeNull();
  });
});
