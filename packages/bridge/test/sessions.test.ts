import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentEvent, apply, DEFAULT_PROFILE, freshState, parseJsonl, type SessionSummary } from "@argus/core";
import { describe, expect, it } from "vitest";
import { Drafts, Typing } from "../src/runtime/agent.ts";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { readDoc, summarize } from "../src/runtime/sessions.ts";
import type { Runtime, RuntimeInit } from "../src/runtime/types.ts";
import { testConfig, tmpRuns, waitFor } from "./helpers.ts";

const multiturn = () =>
  parseJsonl(
    readFileSync(
      fileURLToPath(new URL("../../../fixtures/sessions/question-multiturn.jsonl", import.meta.url)),
      "utf8",
    ),
  );
const results = (evs: AgentEvent[]) => evs.filter((e) => e.type === "result").length;
const isReq = (e: AgentEvent) => e.type === "argus" && e.subtype === "control_request";

/** A fake runtime that remembers the options each agent started with. */
function watched(): { runtime: Runtime; starts: RuntimeInit["options"][] } {
  const inner = fakeRuntime({ "question-multiturn": multiturn() }, { speed: 1000 });
  const starts: RuntimeInit["options"][] = [];
  return {
    starts,
    runtime: {
      name: "fake",
      start: (init) => {
        starts.push(init.options);
        return inner.start(init);
      },
    },
  };
}

/** Runs the first turn of the multi-turn recording, answering its question. */
async function firstTurn(mgr: SessionManager) {
  const s = mgr.create("question-multiturn: what is the EIA's Brent forecast?");
  const req = (await waitFor(() => s.events.find(isReq))) as { id: string };
  s.respond(req.id, { kind: "question", answers: { "Which case?": "Bull" } });
  await waitFor(() => s.status === "idle" && results(s.events) === 1);
  return s;
}

describe("who runs a session", () => {
  const providers = (...list: (string | undefined)[]) => {
    const agents = list.map((provider, i) => ({ ...DEFAULT_PROFILE, id: `a${i}`, ...(provider ? { provider } : {}) }));
    // a recording without a turn has no summary
    const events = [
      { type: "argus", subtype: "roster", agents },
      { type: "argus", subtype: "turn", text: "Hello" },
    ] as AgentEvent[];
    const s = summarize("s", events, 0);
    return [s?.provider, s?.providers];
  };

  it("names its lead's, and everyone's where the team is mixed", () => {
    expect(providers(undefined)).toEqual([undefined, undefined]);
    expect(providers("codex", "codex")).toEqual(["codex", undefined]);
    expect(providers(undefined, "cursor", "cursor")).toEqual([undefined, ["claude", "cursor"]]);
  });
});

describe("sessions across a bridge restart", () => {
  it("lists a recorded session and resumes it where it left off", async () => {
    const runs = tmpRuns();
    const a = watched();
    const before = new SessionManager(testConfig(runs), a.runtime);
    const s1 = await firstTurn(before);
    const sdkId = (s1.events.find((e) => e.type === "system" && e.subtype === "init") as { session_id: string })
      .session_id;
    before.closeAll(); // the bridge stops

    const b = watched();
    const after = new SessionManager(testConfig(runs), b.runtime);
    const [listed] = after.list();
    expect(listed).toMatchObject({ id: s1.id, turns: 1, resumable: true, agents: ["Claude"] });
    expect(listed?.title).toMatch(/^question-multiturn: what is/);
    expect(listed?.open).toBeUndefined();

    const s2 = after.resume(s1.id);
    expect(s2.id).toBe(s1.id);
    expect(after.list()[0]).toMatchObject({ open: true });
    s2.send("And the bear case?");
    await waitFor(() => results(s2.events) === 2);
    await waitFor(() => s2.status === "idle");
    // the agent resumed its SDK session, and played on from its second recorded turn
    expect(b.starts[0]?.resume).toMatchObject({ sessionId: sdkId, fork: false, turns: 1 });
    after.closeAll();

    // one recording: the same file, seq and turn numbering carrying on, ids never reused
    const evs = parseJsonl(readFileSync(join(runs, `${s1.id}.jsonl`), "utf8"));
    const seqs = evs.map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    const turns = evs.filter((e) => e.type === "argus" && e.subtype === "turn") as { turn: number }[];
    expect(turns.map((t) => t.turn)).toEqual([1, 2]);
    const ts = evs.map((e) => e._t ?? 0);
    expect(ts).toEqual([...ts].sort((x, y) => x - y));
    const S = freshState();
    for (const ev of evs) apply(S, ev);
    expect(S.turns).toBe(2);
    expect(S.chat.map((m) => m.kind)).toContain("marker");
    expect(after.list()[0]).toMatchObject({ turns: 2 });
  });

  it("forks a session into a new one that shares its work folder", async () => {
    const runs = tmpRuns();
    const a = watched();
    const mgr = new SessionManager(testConfig(runs), a.runtime);
    const s1 = await firstTurn(mgr);
    const f = mgr.fork(s1.id);
    expect(f.id).not.toBe(s1.id);
    expect(s1.closed).toBe(true);
    f.send("And the bear case?");
    await waitFor(() => results(f.events) === 2);
    expect(a.starts.at(-1)?.resume).toMatchObject({ fork: true, turns: 1 });
    expect(a.starts.at(-1)?.cwd).toBe(join(runs, "work", s1.id));
    mgr.closeAll();
    const listed = mgr.list().find((x) => x.id === f.id);
    expect(listed).toMatchObject({ forkedFrom: s1.id, work: s1.id, turns: 2 });
    // the original is untouched
    expect(mgr.list().find((x) => x.id === s1.id)?.turns).toBe(1);

    // deleting the original keeps the folder the fork still uses
    mgr.delete(s1.id);
    expect(existsSync(join(runs, `${s1.id}.jsonl`))).toBe(false);
    expect(existsSync(join(runs, "work", s1.id))).toBe(true);
    mgr.delete(f.id);
    expect(existsSync(join(runs, "work", s1.id))).toBe(false);
  });

  it("renames and tags open and closed sessions, and refuses bad ids", async () => {
    const runs = tmpRuns();
    const mgr = new SessionManager(testConfig(runs), watched().runtime);
    const s1 = await firstTurn(mgr);
    mgr.setMeta(s1.id, { title: "Brent outlook" });
    mgr.closeAll();
    mgr.setMeta(s1.id, { tags: ["oil", "eia"] });
    expect(mgr.list()[0]).toMatchObject({ title: "Brent outlook", tags: ["oil", "eia"] });
    const S = freshState();
    for (const ev of parseJsonl(readFileSync(join(runs, `${s1.id}.jsonl`), "utf8"))) apply(S, ev);
    expect(S).toMatchObject({ title: "Brent outlook", tags: ["oil", "eia"] });
    expect(() => mgr.resume("../etc/passwd")).toThrow(/No such session/);
    expect(() => mgr.delete("nope")).toThrow(/No such session/);
  });

  it("ignores files in the runs folder that are not sessions", () => {
    const runs = tmpRuns();
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, "notes.jsonl"), '{"hello":1}\n');
    expect(new SessionManager(testConfig(runs), watched().runtime).list()).toEqual([]);
  });
});

describe("typing", () => {
  it("streams the main thread's text deltas, throttled, and ignores sub-agents", () => {
    const t = new Typing();
    const streaming = new Map([["main", "msg_1"]]);
    const delta = (text: string, parent: string | null = null) =>
      ({
        type: "stream_event",
        parent_tool_use_id: parent,
        event: { type: "content_block_delta", delta: { type: "text_delta", text } },
      }) as AgentEvent;
    expect(t.add(delta("Hel"), streaming, 1000)).toMatchObject({ subtype: "partial", message: "msg_1", text: "Hel" });
    expect(t.add(delta("lo"), streaming, 1030)).toBeNull();
    expect(t.add(delta(" world"), streaming, 1100)).toMatchObject({ text: "Hello world" });
    expect(t.add(delta("x", "toolu_1"), streaming, 2000)).toBeNull();
  });
});

describe("documents", () => {
  const raw = (event: unknown) => ({ type: "stream_event", parent_tool_use_id: null, event }) as unknown as AgentEvent;
  it("streams a file as it is typed, once the call says which", () => {
    const d = new Drafts();
    const type = (partial_json: string, t: number) =>
      d.add(raw({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json } }), t);
    d.add(raw({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "c1", name: "Write" } }));
    expect(type('{"file_path":"/w/plan', 1000)).toBeNull();
    expect(type('.md","content":"# Pl', 1200)).toMatchObject({
      subtype: "drafting",
      call: "c1",
      input: { file_path: "/w/plan.md", content: "# Pl" },
    });
    expect(type("an", 1250)).toBeNull();
    d.add(raw({ type: "content_block_stop", index: 1 }));
    expect(type("x", 2000)).toBeNull();
  });

  it("gives out only files the session touched, inside its folder", () => {
    const root = mkdtempSync(join(tmpdir(), "argus-doc-"));
    const repo = join(root, "repo");
    mkdirSync(repo);
    writeFileSync(join(repo, "plan.md"), "the plan");
    writeFileSync(join(repo, "other.md"), "not touched");
    writeFileSync(join(repo, ".env"), "KEY=1");
    writeFileSync(join(root, "outside.md"), "outside");
    symlinkSync(join(root, "outside.md"), join(repo, "link.md"));
    symlinkSync(join(repo, ".env"), join(repo, "env.md"));
    const docs = ["plan.md", "link.md", "env.md", ".env", "../outside.md"].map((file) => ({
      file,
      act: "read" as const,
      call: file,
      t: 0,
    }));
    const s = { id: "s", cwd: repo, docs } as unknown as SessionSummary;
    expect(readDoc(s, "plan.md")).toBe("the plan");
    for (const f of ["other.md", "link.md", "env.md", ".env", "../outside.md"]) expect(readDoc(s, f)).toBeNull();
    expect(readDoc({ ...s, host: "far" }, "plan.md")).toBeNull();
    rmSync(root, { recursive: true });
  });
});
