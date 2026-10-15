import { type AgentEvent, apply, freshState } from "@argus/core";
import { describe, expect, it } from "vitest";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { QUESTION_SCENARIO, testConfig, tmpRuns, waitFor } from "./helpers.ts";

const tags = (evs: AgentEvent[]) =>
  evs
    .filter((e) => e.type === "argus" || e.type === "result")
    .map((e) => (e.type === "argus" ? `argus/${e.subtype}` : "result"));

describe("message queue", () => {
  it("holds messages sent while busy and sends them in order, one turn at a time", async () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const s = mgr.create("first");
    await waitFor(() => s.status === "requires_action");
    expect(s.send("second")).toEqual({ agent: "lead", queued: "lead.q1" });
    expect(s.send("third")).toEqual({ agent: "lead", queued: "lead.q2" });
    const req = s.events.find((e) => e.type === "argus" && e.subtype === "control_request") as { id: string };
    s.respond(req.id, { kind: "question", answers: { "Which color?": "Blue" } });
    await waitFor(() => s.events.filter((e) => e.type === "result").length === 3);
    await waitFor(() => s.status === "idle");
    const turns = s.events.filter((e) => e.type === "argus" && e.subtype === "turn") as {
      text: string;
      queued?: string;
    }[];
    expect(turns.map((t) => [t.text, t.queued])).toEqual([
      ["first", undefined],
      ["second", "lead.q1"],
      ["third", "lead.q2"],
    ]);
    // turns never overlap: every turn after the first starts right after a result
    const seq = tags(s.events).filter((t) => t === "argus/turn" || t === "result");
    expect(seq).toEqual(["argus/turn", "result", "argus/turn", "result", "argus/turn", "result"]);
    // the chat shows queued messages until they go out
    const S = freshState();
    for (const ev of s.events) apply(S, ev);
    expect(S.chat.filter((m) => m.kind === "queued")).toHaveLength(0);
    expect(S.chat.filter((m) => m.kind === "user").map((m) => m.kind === "user" && m.text)).toEqual([
      "first",
      "second",
      "third",
    ]);
    s.close();
  });

  it("send-now stops the current turn and goes first", async () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const s = mgr.create("first");
    await waitFor(() => s.status === "requires_action");
    s.send("later");
    s.send("urgent", "now");
    await waitFor(() => s.events.filter((e) => e.type === "argus" && e.subtype === "turn").length >= 2);
    const second = s.events.filter((e) => e.type === "argus" && e.subtype === "turn")[1] as { text: string };
    expect(second.text).toBe("urgent");
    expect(tags(s.events)).toContain("argus/control_cancelled");
    s.close();
  });

  it("withdraws a held message, and drops held messages on close", async () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const s = mgr.create("first");
    await waitFor(() => s.status === "requires_action");
    s.send("a");
    s.send("b");
    expect(s.cancelQueued("lead.q1")).toBe(true);
    expect(s.cancelQueued("lead.q1")).toBe(false);
    s.close();
    const S = freshState();
    for (const ev of s.events) apply(S, ev);
    expect(S.chat.some((m) => m.kind === "queued")).toBe(false);
  });
});

describe("settings", () => {
  it("records start settings and live changes", async () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const s = mgr.create("go", { permissionMode: "plan", model: "haiku", effort: "low" });
    // the recording's own init reports its model; change settings after it, as a user would
    await waitFor(() => s.events.some((e) => e.type === "system" && e.subtype === "init"));
    await s.setPermissionMode("acceptEdits");
    await s.setModel("sonnet");
    const S = freshState();
    for (const ev of s.events) apply(S, ev);
    expect(S.capabilities).toMatchObject({ permissionMode: "acceptEdits", model: "sonnet", effort: "low" });
    expect((await s.supportedModels()).map((m) => m.value)).toContain("opus");
    s.close();
  });
});
