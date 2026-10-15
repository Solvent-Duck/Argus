import { describe, expect, it } from "vitest";
import { apply, buildScene, freshState, parseJsonl, Timeline, upgradeEvent } from "../src/index.ts";
import { loadSession, questionSession } from "./fixture.ts";

describe("v2 session recording", () => {
  const S = freshState();
  for (const ev of questionSession()) apply(S, ev);

  it("tracks turns, the session lifecycle and capabilities", () => {
    expect(S.turns).toBe(2);
    expect(S.session).toMatchObject({ status: "closed" });
    expect(S.capabilities?.tools).toContain("AskUserQuestion");
    expect(S.capabilities?.mcpServers.map((m) => m.source)).toContain("claudeai");
    expect(S.model).toMatch(/haiku/);
    expect(S.costUsd).toBeGreaterThan(0);
  });

  it("records the question and its answer", () => {
    const controls = [...S.controls.values()];
    expect(controls).toHaveLength(1);
    expect(controls[0]).toMatchObject({ kind: "question", tool: "AskUserQuestion", status: "answered" });
    expect(controls[0]?.response).toMatchObject({ kind: "question" });
    expect(S.chat.map((m) => m.kind)).toEqual(["user", "control", "answer", "user", "answer"]);
  });

  it("each turn gets its own answer and phase cycle", () => {
    expect(S.phase).toBe("done");
    expect(S.error).toBeNull();
    expect(S.queries.length).toBeGreaterThan(0);
  });

  it("builds a scene", () => {
    const scene = buildScene(S, Number.POSITIVE_INFINITY);
    expect(scene.nodes.some((n) => n.type === "query")).toBe(true);
    expect(new Set(scene.nodes.map((n) => n.id)).size).toBe(scene.nodes.length);
  });

  it("replays deterministically through the timeline", () => {
    const tl = new Timeline();
    tl.load(questionSession());
    tl.seek(tl.total);
    const end = JSON.stringify(tl.state.chat);
    tl.seek(0);
    tl.seek(tl.total);
    expect(JSON.stringify(tl.state.chat)).toBe(end);
  });
});

describe("protocol", () => {
  it("upgrades v1 events and drops v1 resets", () => {
    expect(upgradeEvent({ type: "canvas", subtype: "prompt", text: "hi", _t: 5 })).toEqual({
      type: "argus",
      subtype: "turn",
      turn: 1,
      text: "hi",
      _t: 5,
    });
    expect(upgradeEvent({ type: "canvas", subtype: "reset" })).toBeNull();
    expect(parseJsonl('{"type":"canvas","subtype":"reset"}\n{"type":"result","result":"x"}')).toHaveLength(1);
  });

  it("ignores live events it has already seen", () => {
    const tl = new Timeline();
    expect(tl.append({ type: "argus", subtype: "turn", turn: 1, text: "a", seq: 1, _t: 0 })).toBe(true);
    expect(tl.append({ type: "argus", subtype: "turn", turn: 1, text: "a", seq: 1, _t: 0 })).toBe(false);
    expect(tl.state.turns).toBe(1);
  });
});

describe("recorded control flows", () => {
  it("permission-queue: one write allowed, the other denied, a queued follow-up as turn 2", () => {
    const S = freshState();
    for (const ev of loadSession("permission-queue")) apply(S, ev);
    const perms = [...S.controls.values()].filter((c) => c.kind === "permission");
    expect(perms.map((c) => c.response?.kind === "permission" && c.response.behavior)).toEqual([
      "allow",
      "deny",
      "deny",
    ]);
    const writes = S.work.filter((w) => w.tool === "Write");
    expect(writes.map((w) => w.permission)).toEqual(["allowed", "denied", "denied"]);
    expect(writes.every((w) => !w.waiting)).toBe(true);
    expect(S.turns).toBe(2);
    expect(S.chat.some((m) => m.kind === "queued")).toBe(false);
  });

  it("plan-approve: the plan is approved and the mode switches to accept edits", () => {
    const S = freshState();
    for (const ev of loadSession("plan-approve")) apply(S, ev);
    const plan = S.work.find((w) => w.kind === "plan" && w.tool === "ExitPlanMode");
    expect(plan?.extra).toMatchObject({ type: "plan", approved: true });
    expect(S.capabilities?.permissionMode).toBe("acceptEdits");
  });
});

describe("recorded attachments", () => {
  it("attachments: image and PDF sent as blocks, the CSV read from the work folder", () => {
    const S = freshState();
    for (const ev of loadSession("attachments")) apply(S, ev);
    expect(S.attachments.map((a) => [a.name, a.kind, a.path])).toEqual([
      ["spike.pdf", "pdf", "attachments/spike.pdf"],
      ["red-square.png", "image", "attachments/red-square.png"],
      ["revenue.csv", "text", "attachments/revenue.csv"],
    ]);
    expect(S.attachments.every((a) => a.data)).toBe(true); // exported with embedded bytes
    const answer = S.chat.find((m) => m.kind === "answer");
    expect(answer && "text" in answer ? answer.text : "").toMatch(/BLUE HERON[\s\S]*Red[\s\S]*405/);
    const scene = buildScene(S, Number.POSITIVE_INFINITY);
    expect(scene.edges.some((e) => e.id.startsWith("e:att:") && e.id.endsWith("attachments/revenue.csv"))).toBe(true);
  });
});
