import { describe, expect, it } from "vitest";
import { type AgentEvent, apply, buildStages, freshState, type RunState } from "../src/index.ts";
import { questionSession, sampleRun } from "./fixture.ts";

const run = (events: AgentEvent[], count = events.length): RunState => {
  const S = freshState();
  for (const ev of events.slice(0, count)) apply(S, ev);
  return S;
};

describe("stages", () => {
  const events = sampleRun();
  const S = run(events);
  const scene = buildStages(S, Number.POSITIVE_INFINITY);

  it("turns a finished run into searching, reading and results steps ending in the answer", () => {
    const kinds = scene.stages.map((s) => s.kind);
    expect(kinds).toContain("search");
    expect(kinds).toContain("read");
    expect(kinds[kinds.length - 1]).toBe("answer");
    expect(scene.stages.every((s) => s.status === "done")).toBe(true);
    expect(scene.current).toBe(scene.stages[scene.stages.length - 1]?.id);
  });

  it("leads the answer step with the turn's visuals and figures, text last", () => {
    const results = scene.stages.find((s) => s.kind === "results");
    const answer = scene.stages.find((s) => s.kind === "answer");
    expect(results?.items.length).toBeGreaterThan(0);
    expect(answer?.items.map((i) => i.type)).toEqual([...(results?.items.map((i) => i.type) ?? []), "answer"]);
  });

  it("counts what each step covers in its title", () => {
    const read = scene.stages.find((s) => s.kind === "read");
    expect(read?.title).toBe(`Read ${S.sources.length} sources`);
    const urls = new Set(S.queries.flatMap((q) => q.results.map((r) => r.url)));
    expect(scene.stages.find((s) => s.kind === "search")?.title).toBe(`Searched ${urls.size} sources`);
  });

  it("gives every step a unique id and lists them under their turn", () => {
    expect(new Set(scene.stages.map((s) => s.id)).size).toBe(scene.stages.length);
    expect(scene.turns.flatMap((t) => t.stageIds)).toEqual(scene.stages.map((s) => s.id));
  });

  it("only ever moves forward while the run plays", () => {
    let prev = -1;
    for (let i = 1; i <= events.length; i++) {
      const sc = buildStages(run(events, i), Number.POSITIVE_INFINITY);
      const idx = sc.current ? sc.stages.findIndex((s) => s.id === sc.current) : -1;
      expect(idx, `event ${i}`).toBeGreaterThanOrEqual(prev);
      prev = idx;
      // one live step at most
      expect(sc.stages.filter((s) => s.status === "active").length).toBeLessThanOrEqual(1);
    }
  });

  it("speaks in the present tense while a step is live", () => {
    const i = events.findIndex((_, n) => run(events, n + 1).sources.some((s) => s.status === "pending"));
    const sc = buildStages(run(events, i + 1), Number.POSITIVE_INFINITY);
    const cur = sc.stages.find((s) => s.id === sc.current);
    expect(cur?.status).toBe("active");
    expect(cur?.title).toMatch(/^(Searching|Reading|Weighing|Working)/);
  });
});

describe("stages over a multi-turn session", () => {
  const events = questionSession();

  it("groups steps by turn", () => {
    const sc = buildStages(run(events), Number.POSITIVE_INFINITY);
    expect(sc.turns.length).toBe(2);
    for (const t of sc.turns) for (const id of t.stageIds) expect(sc.byId.get(id)?.turn).toBe(t.turn);
    expect(sc.turns.every((t) => t.done)).toBe(true);
  });

  it("shows a pending question as its own waiting step", () => {
    let found = false;
    for (let i = 1; i <= events.length && !found; i++) {
      const S = run(events, i);
      if (![...S.controls.values()].some((c) => c.status === "pending")) continue;
      const sc = buildStages(S, Number.POSITIVE_INFINITY);
      const cur = sc.byId.get(sc.current ?? "");
      expect(cur?.kind).toBe("control");
      expect(cur?.status).toBe("waiting");
      found = true;
    }
    expect(found).toBe(true);
  });
});
