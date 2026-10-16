import { type AgentEvent, POST_NOTE_TOOL, READ_NOTES_TOOL } from "@argus/core";
import { describe, expect, it } from "vitest";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { FileRegistry } from "../src/runtime/files.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import type { Workspace } from "../src/runtime/workspace.ts";
import { testConfig, tmpRuns, waitFor } from "./helpers.ts";

const init = (id: string): AgentEvent => ({ type: "system", subtype: "init", model: "fake", session_id: id, _t: 0 });
const say = (text: string, t: number, cost = 0.01): AgentEvent[] => [
  { type: "assistant", message: { content: [{ type: "text", text }] }, _t: t },
  { type: "result", subtype: "success", is_error: false, result: text, total_cost_usd: cost, _t: t + 1 },
];
const call = (
  id: string,
  name: string,
  input: Record<string, unknown>,
  t: number,
  out = "(recorded)",
): AgentEvent[] => [
  { type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] }, _t: t },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: out }] }, _t: t + 1 },
];

/** Recordings by name; a turn plays the one named in its text, else `answer`. */
const SCENARIOS: Record<string, AgentEvent[]> = {
  answer: [init("s-answer"), ...say("Done.", 5)],
  pricey: [init("s-pricey"), ...say("That was expensive.", 5, 0.25)],
  slow: [init("s-slow"), ...say("Late.", 10_000_000)],
  "post-a-note": [
    init("s-note"),
    ...call("tu_n1", POST_NOTE_TOOL, { text: "CATL leads with 37.9%." }, 5),
    ...call("tu_n2", READ_NOTES_TOOL, {}, 8),
    ...say("Shared it.", 10),
  ],
  "write-the-file": [
    init("s-write"),
    ...call("tu_w1", "Write", { file_path: "notes.md", content: "mine" }, 5, "File created"),
    ...say("Wrote it.", 10),
  ],
  "edit-the-file": [
    init("s-edit"),
    ...call("tu_e1", "Edit", { file_path: "notes.md", old_string: "a", new_string: "b" }, 5, "Edited"),
    ...say("Edited it.", 10),
  ],
};

const team = (prompt: string, maxBusy = 4) => {
  const cfg = { ...testConfig(tmpRuns()), maxBusy, allowWrite: true };
  const mgr = new SessionManager(cfg, fakeRuntime(SCENARIOS, { speed: 1000 }));
  return mgr.create(prompt, {}, [], { agents: ["claude", "researcher", "analyst"] });
};
const ofType = (ws: Workspace, subtype: string) =>
  ws.events.filter((e) => e.type === "argus" && e.subtype === subtype) as (AgentEvent & Record<string, unknown>)[];
const resultOf = (ws: Workspace, toolUseId: string) =>
  ws.events.find(
    (e) => e.type === "user" && JSON.stringify((e as { message?: unknown }).message).includes(`"${toolUseId}"`),
  );

describe("notes", () => {
  it("shares a note with teammates, who each read it once", () => {
    const ws = team("hello");
    expect(ws.postNote("claude", "CATL leads with 37.9%.")).toBe(
      "Shared with 2 teammates. They see it when they read their notes.",
    );
    expect(ofType(ws, "note")[0]).toMatchObject({ id: "claude.n1", text: "CATL leads with 37.9%.", agent: "claude" });
    expect(ws.readNotes("researcher")).toBe("From Claude:\nCATL leads with 37.9%.");
    expect(ws.readNotes("researcher")).toBe("No new notes from your teammates.");
    expect(ws.readNotes("claude")).toBe("No new notes from your teammates.");
    expect(ws.readNotes("analyst")).toContain("CATL");
    ws.close();
  });

  it("posts and reads for real when the fake runtime replays the tools", async () => {
    const ws = team("post-a-note");
    await waitFor(() => ws.status === "idle" && ofType(ws, "note").length === 1);
    expect(JSON.stringify(resultOf(ws, "tu_n1"))).toContain("Shared with 2 teammates");
    // its own note is not news to it
    expect(JSON.stringify(resultOf(ws, "tu_n2"))).toContain("No new notes");
    expect(JSON.stringify(ws.events)).not.toContain("(recorded)");
    ws.close();
  });
});

describe("file registry", () => {
  const ev = (agent: string, blocks: unknown[], type = "assistant"): AgentEvent =>
    ({ type, agent, message: { content: blocks } }) as AgentEvent;
  const use = (agent: string, id: string, name: string, file = "a.md") =>
    ev(agent, [{ type: "tool_use", id, name, input: { file_path: file } }]);
  const ok = (agent: string, id: string, isError = false) =>
    ev(agent, [{ type: "tool_result", tool_use_id: id, ...(isError ? { is_error: true } : {}) }], "user");

  it("refuses a write over a teammate's newer change until the file is read again", () => {
    const reg = new FileRegistry("/work");
    reg.observe(use("a", "r1", "Read"));
    reg.observe(ok("a", "r1"));
    expect(reg.check("a", "Edit", { file_path: "a.md" })).toBeNull();
    reg.observe(use("b", "w1", "Write"));
    reg.observe(ok("b", "w1"));
    const stale = reg.check("a", "Edit", { file_path: "/work/a.md" }, (id) => id.toUpperCase());
    expect(stale).toMatchObject({ file: "a.md", other: "b" });
    expect(stale?.message).toContain("B changed a.md after you last read it");
    // B may keep writing its own change; reads and other files are fine
    expect(reg.check("b", "Edit", { file_path: "a.md" })).toBeNull();
    expect(reg.check("a", "Read", { file_path: "a.md" })).toBeNull();
    expect(reg.check("a", "Write", { file_path: "other.md" })).toBeNull();
    reg.observe(use("a", "r2", "Read"));
    reg.observe(ok("a", "r2"));
    expect(reg.check("a", "Edit", { file_path: "a.md" })).toBeNull();
  });

  it("ignores calls that failed", () => {
    const reg = new FileRegistry("/work");
    reg.observe(use("b", "w1", "Write"));
    reg.observe(ok("b", "w1", true));
    expect(reg.check("a", "Write", { file_path: "a.md" })).toBeNull();
  });

  it("refuses the stale write in a session, and records the conflict", async () => {
    const ws = team("write-the-file");
    await waitFor(() => ws.status === "idle");
    ws.send("edit-the-file now", "next", [], "researcher");
    await waitFor(() => ws.status === "idle" && ofType(ws, "conflict").length === 1);
    expect(ofType(ws, "conflict")[0]).toMatchObject({
      agent: "researcher",
      file: "notes.md",
      other: "Claude",
      kind: "stale_write",
    });
    const refused = JSON.stringify(resultOf(ws, "tu_e1"));
    expect(refused).toContain("Claude changed notes.md after you last read it");
    expect(refused).toContain('"is_error":true');
    ws.close();
  });
});

describe("busy agents", () => {
  it("holds a message for a free slot, then sends it", async () => {
    const ws = team("slow", 1);
    await waitFor(() => ws.status === "running");
    const r = ws.send("answer me", "next", [], "researcher");
    expect(r).toEqual({ agent: "researcher", queued: "researcher.h1" });
    expect(ofType(ws, "queued").at(-1)).toMatchObject({ id: "researcher.h1", reason: "capacity", agent: "researcher" });
    // a held message can be withdrawn like any queued one
    expect(ws.send("and this", "next", [], "analyst")).toEqual({ agent: "analyst", queued: "analyst.h2" });
    expect(ws.cancelQueued("analyst.h2")).toBe(true);

    // stop Claude once its turn is under way (the fake runtime ignores an interrupt that comes before)
    await waitFor(() => ws.events.some((e) => e.agent === "claude" && e.type === "system"));
    await ws.interrupt("claude");
    const turn = await waitFor(() =>
      ws.events.find((e) => e.agent === "researcher" && e.type === "argus" && e.subtype === "turn"),
    );
    expect(turn).toMatchObject({ text: "answer me", queued: "researcher.h1" });
    expect(ws.events.some((e) => e.agent === "analyst" && e.type === "argus" && e.subtype === "turn")).toBe(false);
    ws.close();
  });
});

describe("budgets", () => {
  it("stops giving an agent new turns once it spends its budget, until it is raised", async () => {
    const ws = team("hello");
    await ws.updateAgent("analyst", { budgetUsd: 0.1 });
    ws.send("pricey question", "next", [], "analyst");
    await waitFor(() => ofType(ws, "budget").length === 1);
    expect(ofType(ws, "budget")[0]).toMatchObject({ agent: "analyst", spentUsd: 0.25, budgetUsd: 0.1 });
    expect(() => ws.send("again", "next", [], "analyst")).toThrow(/Analyst has spent its \$0\.10 budget/);
    await expect(ws.consult("claude", "analyst", "Hi?")).rejects.toThrow(/spent its budget/);

    await ws.updateAgent("analyst", { budgetUsd: 1 });
    expect(ws.send("again", "next", [], "analyst")).toMatchObject({ agent: "analyst" });
    ws.close();
  });
});
