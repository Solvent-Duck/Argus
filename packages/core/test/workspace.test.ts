import { describe, expect, it } from "vitest";
import { type AgentEvent, DEFAULT_AGENT, WorkspaceTimeline } from "../src/index.ts";
import { questionSession } from "./fixture.ts";

const roster: AgentEvent = {
  type: "argus",
  subtype: "roster",
  _t: 0,
  agents: [
    { id: "lead", name: "Claude", role: "General", instructions: "", color: "#2f56e0" },
    { id: "analyst", name: "Analyst", role: "Numbers", instructions: "Show your working.", color: "#0b7a83" },
  ],
};
const say = (agent: string, t: number, text: string): AgentEvent => ({
  type: "assistant",
  agent,
  _t: t,
  message: { content: [{ type: "text", text }] },
});
const turn = (agent: string, t: number, text: string): AgentEvent => ({
  type: "argus",
  subtype: "turn",
  agent,
  _t: t,
  turn: 1,
  text,
});
const done = (agent: string, t: number): AgentEvent => ({ type: "result", agent, _t: t, result: "" });

describe("WorkspaceTimeline", () => {
  it("keeps one state per agent and one merged thread", () => {
    const ws = new WorkspaceTimeline();
    ws.load([
      roster,
      turn("lead", 10, "Hi Claude"),
      say("lead", 20, "Hello."),
      done("lead", 21),
      turn("analyst", 30, "Crunch it"),
      say("analyst", 40, "Done: 42."),
      done("analyst", 41),
    ]);
    ws.seek(ws.total);
    expect(ws.roster.map((a) => a.name)).toEqual(["Claude", "Analyst"]);
    expect(ws.agent("lead").state.turns).toBe(1);
    expect(ws.agent("analyst").state.turns).toBe(1);
    expect(ws.thread().map((x) => `${x.agent}:${x.item.kind}`)).toEqual([
      "lead:user",
      "lead:answer",
      "analyst:user",
      "analyst:answer",
    ]);
  });

  it("scrubs every agent together", () => {
    const ws = new WorkspaceTimeline();
    ws.load([roster, turn("lead", 10, "a"), turn("analyst", 30, "b"), say("analyst", 40, "c")]);
    ws.seek(20);
    expect(ws.agent("lead").state.turns).toBe(1);
    expect(ws.agent("analyst").state.turns).toBe(0);
    expect(ws.thread()).toHaveLength(1);
  });

  it("treats untagged recordings as the default agent", () => {
    const ws = new WorkspaceTimeline();
    ws.load(questionSession());
    ws.seek(ws.total);
    expect(ws.agentIds()).toEqual([DEFAULT_AGENT]);
    expect(ws.roster).toHaveLength(1);
    expect(ws.agent(DEFAULT_AGENT).state.turns).toBe(2);
  });

  it("tracks consults and their replies as of the current time", () => {
    const ws = new WorkspaceTimeline();
    ws.load([
      roster,
      { type: "argus", subtype: "consult", _t: 50, id: "k1", from: "lead", to: "analyst", question: "What is 6×7?" },
      { type: "argus", subtype: "consult_reply", _t: 60, id: "k1", from: "analyst", text: "42" },
    ]);
    ws.seek(55);
    // an older recording: no depth or status, so depth 1, and a reply means replied
    expect(ws.consults).toEqual([
      { id: "k1", from: "lead", to: "analyst", question: "What is 6×7?", t: 50, depth: 1, status: "pending" },
    ]);
    ws.seek(60);
    expect(ws.consults[0]?.reply).toEqual({ text: "42", t: 60 });
    expect(ws.consults[0]?.status).toBe("replied");
  });

  it("appends live events to the right agent and ignores repeats", () => {
    const ws = new WorkspaceTimeline();
    expect(ws.append({ ...turn("analyst", 5, "x"), seq: 1 })).toBe(true);
    expect(ws.append({ ...turn("analyst", 5, "x"), seq: 1 })).toBe(false);
    expect(ws.agent("analyst").state.turns).toBe(1);
    expect(ws.vt).toBe(5);
  });
});
