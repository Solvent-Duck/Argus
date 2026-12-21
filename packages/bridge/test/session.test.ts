import { readFileSync } from "node:fs";
import { type AgentEvent, apply, freshState, parseJsonl } from "@argus/core";
import { describe, expect, it } from "vitest";
import { toPermissionResult } from "../src/control/callbacks.ts";
import { PendingControls } from "../src/control/pending.ts";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { QUESTION_SCENARIO, testConfig, tmpRuns, waitFor } from "./helpers.ts";

const subtypes = (evs: AgentEvent[]) => evs.map((e) => (e.type === "argus" ? `argus/${e.subtype}` : e.type));

describe("AgentSession on the fake runtime", () => {
  it("runs a turn, round-trips a question, then takes a follow-up", async () => {
    const runs = tmpRuns();
    const mgr = new SessionManager(testConfig(runs), fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const s = mgr.create("Pick a color for me");
    const req = await waitFor(() => s.events.find((e) => e.type === "argus" && e.subtype === "control_request"));
    expect(s.status).toBe("requires_action");
    const id = (req as { id: string }).id;
    expect(s.respond(id, { kind: "question", answers: { "Which color?": "Blue" } })).toBe(true);
    expect(s.respond(id, { kind: "question", answers: {} })).toBe(false); // first answer wins
    await waitFor(() => s.status === "idle");

    s.send("And why?");
    await waitFor(() => s.events.filter((e) => e.type === "result").length === 2);
    await waitFor(() => s.status === "idle");
    s.close();
    expect(s.status).toBe("closed");

    const seqs = s.events.map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(subtypes(s.events).slice(0, 6)).toEqual([
      "argus/header",
      "argus/roster",
      "argus/settings",
      "argus/toolkit",
      "argus/presets",
      "argus/turn",
    ]);

    // the recording replays into the same state
    const S = freshState();
    for (const ev of parseJsonl(readFileSync(s.file, "utf8"))) apply(S, ev);
    expect(S.turns).toBe(2);
    expect([...S.controls.values()][0]?.status).toBe("answered");
    expect(S.chat.filter((m) => m.kind === "answer")).toHaveLength(2);
    expect(S.session?.status).toBe("closed");
  });

  it("denying a question skips the rest of that turn", async () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const s = mgr.create("Pick a color");
    const req = await waitFor(() => s.events.find((e) => e.type === "argus" && e.subtype === "control_request"));
    s.respond((req as { id: string }).id, { kind: "question", dismissed: true });
    await waitFor(() => s.status === "idle");
    const texts = s.events.filter((e) => e.type === "assistant").flatMap((e) => JSON.stringify(e));
    expect(texts.join()).not.toContain("You picked Blue");
    s.close();
  });

  it("interrupt cancels pending requests and ends the turn", async () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const s = mgr.create("Pick a color");
    await waitFor(() => s.status === "requires_action");
    await s.interrupt();
    await waitFor(() => s.status === "idle");
    expect(subtypes(s.events)).toContain("argus/control_cancelled");
    expect(s.events.at(-2)).toMatchObject({ type: "result", is_error: true });
    s.close();
  });

  it("starts a second session while the first is busy, and leaves the first working", async () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const life: { id: string; state: string; active?: boolean }[] = [];
    mgr.onLifecycle((ev) => life.push(ev));
    const a = mgr.create("one");
    await waitFor(() => a.status === "requires_action");
    const b = mgr.create("two");
    await waitFor(() => b.status === "requires_action");
    // both are live; the newer one is the one a page with no session follows
    expect(a.status).toBe("requires_action");
    expect(mgr.active).toBe(b);
    expect(
      mgr
        .list()
        .filter((s) => s.open)
        .map((s) => s.status),
    ).toEqual(["requires_action", "requires_action"]);
    expect(life.filter((e) => e.id === a.id && e.state === "requires_action").at(-1)?.active).toBe(true);
    expect(life.filter((e) => e.id === b.id).every((e) => e.active)).toBe(true);

    // the first carries on in the background: answering it ends its turn, reported without the active mark
    const req = a.events.find((e) => e.type === "argus" && e.subtype === "control_request") as { id: string };
    a.respond(req.id, { kind: "question", answers: { "Which color?": "Blue" } });
    await waitFor(() => a.status === "idle");
    expect(life.filter((e) => e.id === a.id).at(-1)).toMatchObject({ state: "idle" });
    expect(life.filter((e) => e.id === a.id).at(-1)?.active).toBeUndefined();

    // reopening it makes it the active one again, and the other, still waiting, is left alone
    expect(mgr.resume(a.id)).toBe(a);
    expect(mgr.active).toBe(a);
    expect(b.status).toBe("requires_action");

    // an idle active session still makes way for a new one
    const c = mgr.create("three");
    expect(a.status).toBe("closed");
    expect(mgr.active).toBe(c);
    mgr.closeAll();
  });
});

describe("controls", () => {
  it("maps answers onto SDK permission results", () => {
    const input = { questions: [] };
    expect(toPermissionResult(input, { kind: "question", answers: { Q: "A" } })).toEqual({
      behavior: "allow",
      updatedInput: { questions: [], answers: { Q: "A" } },
    });
    expect(toPermissionResult(input, { kind: "permission", behavior: "deny", interrupt: true })).toMatchObject({
      behavior: "deny",
      interrupt: true,
    });
    expect(
      toPermissionResult(input, { kind: "permission", behavior: "allow", always: true }, [
        { type: "setMode", mode: "acceptEdits", destination: "session" },
      ]),
    ).toMatchObject({
      behavior: "allow",
      updatedPermissions: [{ type: "setMode" }],
    });
    expect(toPermissionResult(input, null)).toMatchObject({ behavior: "deny" });
  });

  it("rejects answers of the wrong kind and cancels on abort", async () => {
    const events: AgentEvent[] = [];
    const pc = new PendingControls((e) => events.push(e));
    const ac = new AbortController();
    const p = pc.request({ kind: "permission", tool: "Bash" }, ac.signal);
    expect(pc.respond("c1", { kind: "question", dismissed: true })).toBe(false);
    ac.abort();
    expect(await p).toBeNull();
    expect(events.map((e) => (e as { subtype: string }).subtype)).toEqual(["control_request", "control_cancelled"]);
  });
});
