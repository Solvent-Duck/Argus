import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  buildScene,
  CURSOR_IDLE_MS,
  cursorStatus,
  freshState,
  type RunState,
  Timeline,
} from "../src/index.ts";
import { questionSession, sampleRun } from "./fixture.ts";

const stateAt = (events: AgentEvent[], count = events.length): RunState => {
  const S = freshState();
  for (const ev of events.slice(0, count)) apply(S, ev);
  return S;
};

describe("cursors", () => {
  const sample = sampleRun();
  const question = questionSession();

  it("puts one cursor on the node the agent is on, owned by the actor", () => {
    const S = stateAt(sample);
    const sc = buildScene(S, S.lastT, { actor: "analyst" });
    expect(sc.cursors).toHaveLength(1);
    const [c] = sc.cursors;
    expect(c?.actor).toBe("analyst");
    expect(c?.node).toBe(S.cursor);
    expect({ x: c?.x, y: c?.y, visible: c?.visible }).toEqual(sc.cursor);
    expect(buildScene(S, S.lastT).cursors[0]?.actor).toBe("agent");
  });

  it("says what the agent is doing as it moves through the run", () => {
    const verbs = new Set<string>();
    const S = freshState();
    for (const ev of sample) {
      apply(S, ev);
      verbs.add(buildScene(S, S.lastT).cursors[0]?.verb ?? "");
    }
    const all = [...verbs];
    expect(all.some((v) => v.startsWith("Searching "))).toBe(true);
    expect(all.some((v) => v.startsWith("Reading "))).toBe(true);
    expect(all).toContain("Done");
  });

  it("is done when the turn ends", () => {
    const S = stateAt(sample);
    const [c] = buildScene(S, S.lastT).cursors;
    expect(c?.status).toBe("done");
    expect(c?.verb).toBe("Done");
  });

  it("waits while a request to you is pending", () => {
    const asked = question.findIndex((e) => e.type === "argus" && e.subtype === "control_request") + 1;
    const S = stateAt(question, asked);
    const [c] = buildScene(S, S.lastT).cursors;
    expect(c?.status).toBe("waiting");
    expect(c?.verb).toBe("Waiting for you");
  });

  it("goes idle when a working agent has been quiet for a while", () => {
    const S = stateAt(sample, Math.floor(sample.length / 2));
    expect(cursorStatus(S, S.lastT)).toBe("working");
    expect(cursorStatus(S, S.lastT + CURSOR_IDLE_MS)).toBe("working");
    expect(cursorStatus(S, S.lastT + CURSOR_IDLE_MS + 1)).toBe("idle");
    expect(buildScene(S, S.lastT + CURSOR_IDLE_MS + 1).cursors[0]?.since).toBe(S.lastT);
  });

  it("is where playing forward put it after seeking back", () => {
    const tl = new Timeline();
    tl.load(sample);
    const mid = tl.total / 2;
    tl.seek(tl.total);
    tl.seek(mid);
    const seeked = buildScene(tl.state, mid).cursors;
    const forward = stateAt(
      tl.events,
      tl.events.findIndex((e) => (e._t ?? 0) > mid),
    );
    expect(seeked).toEqual(buildScene(forward, mid).cursors);
  });
});
