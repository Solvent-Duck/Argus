import { describe, expect, it } from "vitest";
import { apply, buildScene, freshState } from "../src/index.ts";
import { sampleRun } from "./fixture.ts";

describe("scene", () => {
  const S = freshState();
  for (const ev of sampleRun()) apply(S, ev);
  const scene = buildScene(S, Number.POSITIVE_INFINITY);

  it("gives every node a unique id", () => {
    expect(new Set(scene.nodes.map((n) => n.id)).size).toBe(scene.nodes.length);
  });

  it("does not overlap cards within a column", () => {
    const cards = scene.nodes.filter((n) => ["query", "source", "choice", "work", "figure"].includes(n.type));
    for (const a of cards)
      for (const b of cards) {
        if (a === b || a.x !== b.x) continue;
        const overlap = a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap, `${a.id} overlaps ${b.id}`).toBe(false);
      }
  });

  it("only animates nodes in from things that exist", () => {
    for (const n of scene.nodes) if (n.from && n.from !== "cursor") expect(scene.byId.has(n.from), n.id).toBe(true);
  });

  it("collapses thoughts once the run is done", () => {
    expect(scene.nodes.filter((n) => n.type === "thought").every((n) => n.type === "thought" && !n.fresh)).toBe(true);
  });

  it("has finite bounds", () => {
    expect(Number.isFinite(scene.bounds.x0 + scene.bounds.x1 + scene.bounds.y0 + scene.bounds.y1)).toBe(true);
  });
});
