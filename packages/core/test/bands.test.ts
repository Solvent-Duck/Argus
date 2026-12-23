import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  BAND_GAP,
  buildScene,
  freshState,
  SceneBuilder,
  type SceneNode,
  SpatialIndex,
  syntheticSession,
  Timeline,
} from "../src/index.ts";
import { questionSession } from "./fixture.ts";

const CARDS = new Set(["query", "source", "choice", "call", "fold", "figure", "turn", "answer", "changes", "next"]);
/** Every turn open and nothing folded, for tests of the whole layout. */
const allOpen = (S: { turns: number }) => ({
  frames: new Map(
    Array.from({ length: S.turns }, (_, i) => [`turn:${i + 1}`, `fold:${i + 1}`, `sources:${i + 1}`]).flatMap((k) =>
      k.map((x) => [x, true] as const),
    ),
  ),
});
const cards = (nodes: SceneNode[]) => nodes.filter((n) => CARDS.has(n.type));
const overlap = (a: SceneNode, b: SceneNode) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** A sub-agent frame holds its own work: being inside it is not an overlap. */
const holds = (a: SceneNode, b: SceneNode) =>
  a.type === "call" && !!a.frame && b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;
const clash = (a: SceneNode, b: SceneNode) => overlap(a, b) && !holds(a, b) && !holds(b, a);
const run = (events: AgentEvent[]) => {
  const S = freshState();
  for (const ev of events) apply(S, ev);
  return S;
};

describe("turn bands", () => {
  it("stacks one band per turn without overlap", () => {
    const S = run(questionSession());
    const scene = buildScene(S, Number.POSITIVE_INFINITY);
    expect(scene.bands.map((b) => b.turn)).toEqual([1, 2]);
    const [b1, b2] = scene.bands;
    expect(b2?.y).toBe((b1?.y ?? 0) + (b1?.h ?? 0) + BAND_GAP);
    expect(scene.nodes.filter((n) => n.type === "turn").map((n) => n.type === "turn" && n.text)).toHaveLength(2);
    const cs = cards(scene.nodes);
    for (const a of cs) for (const b of cs) if (a !== b) expect(clash(a, b), `${a.id} overlaps ${b.id}`).toBe(false);
  });

  it("shows what a single turn was asked, without a number", () => {
    const S = run([{ type: "argus", subtype: "turn", turn: 1, text: "hi" }]);
    expect(buildScene(S, 0).byId.get("turn:1")).toMatchObject({ type: "turn", text: "hi", many: false });
  });

  it("lays out a large synthetic session without overlap and with every card kind", () => {
    const S = run(syntheticSession({ turns: 6, callsPerTurn: 40 }));
    const scene = buildScene(S, Number.POSITIVE_INFINITY, allOpen(S));
    const kinds = new Set(scene.nodes.flatMap((n) => (n.type === "call" ? [n.kind] : [])));
    expect([...kinds].sort()).toEqual(["agent", "compute", "consult", "effect", "integration", "question", "todo"]);
    const cs = cards(scene.nodes);
    const idx = new SpatialIndex(cs);
    for (const a of cs)
      for (const b of idx.search({ x0: a.x, y0: a.y, x1: a.x + a.w, y1: a.y + a.h }))
        if (a !== b) expect(clash(a, b), `${a.id}/${b.id}`).toBe(false);
  });

  it("tags sub-agent work with its scope", () => {
    const S = run(syntheticSession({ turns: 2, callsPerTurn: 40 }));
    const scoped = S.queries.filter((q) => q.scope !== "main");
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.every((q) => S.workById.get(`w:${q.scope}`)?.kind === "agent")).toBe(true);
  });

  it("links controls to the call that asked", () => {
    const S = run(syntheticSession({ turns: 3, callsPerTurn: 40 }));
    const asks = S.work.filter((w) => w.kind === "question");
    expect(asks.length).toBeGreaterThan(0);
    expect(asks.every((w) => w.extra?.type === "questions" && Object.values(w.extra.answers ?? {})[0] === "B")).toBe(
      true,
    );
    const perm = run([
      {
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "x", name: "Bash", input: { command: "rm a" } }] },
      },
      { type: "argus", subtype: "control_request", id: "c1", kind: "permission", tool: "Bash", tool_use_id: "x" },
    ]);
    expect(perm.workById.get("w:x")?.permission).toBe("pending");
    apply(perm, {
      type: "argus",
      subtype: "control_response",
      id: "c1",
      response: { kind: "permission", behavior: "deny" },
    });
    expect(perm.workById.get("w:x")?.permission).toBe("denied");
  });
});

describe("incremental scene", () => {
  it("reuses earlier bands' node objects while the current turn changes", () => {
    const events = syntheticSession({ turns: 3, callsPerTurn: 20 });
    const tl = new Timeline();
    tl.load(events);
    const builder = new SceneBuilder();
    const lastTurnStart = events.findLastIndex((e) => e.type === "argus" && e.subtype === "turn");
    tl.seek(events[lastTurnStart + 4]?._t ?? 0);
    const before = builder.build(tl.state, tl.vt);
    tl.seek(tl.total);
    const after = builder.build(tl.state, tl.vt);
    const band1 = before.nodes.filter((n) => n.turn === 1);
    expect(band1.length).toBeGreaterThan(10);
    for (const n of band1) expect(after.byId.get(n.id)).toBe(n);
    const band3 = after.nodes.filter((n) => n.turn === 3 && n.type === "call");
    expect(band3.some((n) => before.byId.get(n.id) !== n)).toBe(true);
  });

  it("matches a from-scratch build", () => {
    const events = syntheticSession({ turns: 3, callsPerTurn: 20 });
    const tl = new Timeline();
    tl.load(events);
    const builder = new SceneBuilder();
    for (const f of [0.2, 0.5, 0.9, 1]) {
      tl.seek(tl.total * f);
      const inc = builder.build(tl.state, tl.vt);
      const fresh = buildScene(tl.state, tl.vt);
      expect(inc.nodes.map((n) => [n.id, n.x, n.y, n.h])).toEqual(fresh.nodes.map((n) => [n.id, n.x, n.y, n.h]));
    }
  });
});

describe("spatial index", () => {
  it("returns the same nodes as a linear scan", () => {
    const scene = buildScene(run(syntheticSession({ turns: 4, callsPerTurn: 30 })), Number.POSITIVE_INFINITY);
    const view = { x0: 300, y0: 800, x1: 1400, y1: 1900 };
    const brute = scene.nodes.filter(
      (n) => n.type !== "thought" && n.x + n.w >= view.x0 && n.x <= view.x1 && n.y + n.h >= view.y0 && n.y <= view.y1,
    );
    expect(new Set(scene.index.search(view))).toEqual(new Set(brute));
    const hit = brute.find((n) => n.type === "call");
    if (hit) expect(scene.index.at(hit.x + 5, hit.y + 5)).toBe(hit);
  });
});

describe("performance", () => {
  it("builds a 1k-event session quickly, and rebuilds incrementally faster", () => {
    const events = syntheticSession({ turns: 10, callsPerTurn: 45 });
    expect(events.length).toBeGreaterThan(1000);
    const S = run(events);
    const builder = new SceneBuilder();
    let t0 = performance.now();
    const open = allOpen(S);
    const scene = builder.build(S, Number.POSITIVE_INFINITY, open);
    const cold = performance.now() - t0;
    S.bandRev[10] = (S.bandRev[10] ?? 0) + 1; // the active turn changed
    t0 = performance.now();
    builder.build(S, Number.POSITIVE_INFINITY, open);
    const warm = performance.now() - t0;
    expect(scene.nodes.length).toBeGreaterThan(1000);
    expect(cold).toBeLessThan(250);
    expect(warm).toBeLessThan(cold);
  });
});
