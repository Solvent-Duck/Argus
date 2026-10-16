import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  type AgentProfile,
  apply,
  type BoardAgent,
  buildBoard,
  DEFAULT_PROFILE,
  freshState,
} from "../src/index.ts";
import { questionSession, sampleRun } from "./fixture.ts";

const profile = (id: string): AgentProfile => ({ ...DEFAULT_PROFILE, id, name: id });
const agent = (id: string, events: AgentEvent[], count = events.length): BoardAgent => {
  const state = freshState();
  for (const ev of events.slice(0, count)) apply(state, ev);
  return { profile: profile(id), state };
};
const END = Number.POSITIVE_INFINITY;

describe("board", () => {
  const sample = sampleRun();
  const question = questionSession();
  const asked = question.findIndex((e) => e.type === "argus" && e.subtype === "control_request") + 1;

  it("asks for review of finished work you haven't seen, and goes quiet once you have", () => {
    const [w] = buildBoard([agent("a", sample)], END, {});
    expect(w?.attention).toBe("review");
    expect(w?.size).toBe("l");
    expect(w?.headline).toBe("Finished");
    expect(w?.answer.length).toBeGreaterThan(0);
    expect(w?.visual ?? w?.figures[0]).toBeTruthy();
    const [seen] = buildBoard([agent("a", sample)], END, { a: END });
    expect(seen?.attention).toBe("idle");
    expect(seen?.size).toBe("s");
  });

  it("shows what a working agent is doing", () => {
    const [w] = buildBoard([agent("a", sample, Math.floor(sample.length / 2))], END, {});
    expect(w?.attention).toBe("active");
    expect(w?.size).toBe("m");
    expect(w?.stage?.status).toBe("active");
    expect(w?.headline).toBe(w?.stage?.title);
  });

  it("puts an agent blocked on you first, with the request", () => {
    const board = buildBoard([agent("done", sample), agent("blocked", question, asked)], END, {});
    expect(board.map((w) => w.agent)).toEqual(["blocked", "done"]);
    expect(board[0]?.attention).toBe("input");
    expect(board[0]?.control?.kind).toBe("question");
    expect(board[0]?.waiting).toBe(1);
    expect(board[0]?.headline).toBe("Has a question for you");
  });

  it("keeps agents never asked anything last, in roster order", () => {
    const board = buildBoard([agent("x", []), agent("y", []), agent("busy", sample, 40)], END, {});
    expect(board.map((w) => `${w.agent}:${w.attention}`)).toEqual(["busy:active", "x:empty", "y:empty"]);
  });
});
