import { describe, expect, it } from "vitest";
import { apply, buildScene, FOCUS_MIN, figureHeight, figureLines, freshState } from "../src/index.ts";
import { sampleRun } from "./fixture.ts";

describe("scene", () => {
  const S = freshState();
  for (const ev of sampleRun()) apply(S, ev);
  const scene = buildScene(S, Number.POSITIVE_INFINITY);

  it("gives every node a unique id", () => {
    expect(new Set(scene.nodes.map((n) => n.id)).size).toBe(scene.nodes.length);
  });

  it("does not overlap cards within a column", () => {
    const cards = scene.nodes.filter((n) =>
      ["query", "source", "choice", "call", "fold", "figure", "turn", "answer", "visual", "changes", "next"].includes(
        n.type,
      ),
    );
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

describe("focus", () => {
  const run = sampleRun();
  const at = (count: number) => {
    const S = freshState();
    for (const ev of run.slice(0, count)) apply(S, ev);
    return { S, scene: buildScene(S, Number.POSITIVE_INFINITY) };
  };
  const inside = (p: { x: number; y: number }, b: { x0: number; y0: number; x1: number; y1: number }) =>
    p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1;

  it("frames the whole run before work starts", () => {
    const { scene } = at(0);
    expect(scene.focus).toEqual(scene.bounds);
  });

  it("frames the active lane around the cursor, smaller than the run but not a single card", () => {
    // every point where the cursor is on a card mid-run
    let checked = 0;
    let zoomed = 0;
    for (let i = 10; i < run.length; i += 7) {
      const { S, scene } = at(i);
      if (S.cursor === "goal" || S.cursor === "chat") continue;
      const f = scene.focus;
      expect(inside(scene.cursor, f), `cursor in focus at event ${i}`).toBe(true);
      expect(f.x1 - f.x0).toBeGreaterThanOrEqual(Math.min(FOCUS_MIN.w, scene.bounds.x1 - scene.bounds.x0) - 1);
      expect(f.y1 - f.y0).toBeGreaterThanOrEqual(Math.min(FOCUS_MIN.h, scene.bounds.y1 - scene.bounds.y0) - 1);
      // once the run is wider than one focus area, focusing zooms in
      if (scene.bounds.x1 - scene.bounds.x0 > FOCUS_MIN.w) {
        expect(f.x1 - f.x0).toBeLessThan(scene.bounds.x1 - scene.bounds.x0);
        zoomed++;
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(5);
    expect(zoomed).toBe(checked);
  });

  it("frames the output while the answer is written", () => {
    const { S, scene } = at(run.length);
    expect(S.cursor).toBe("chat");
    expect(scene.focus.x1).toBeGreaterThan(scene.lanes.out.x);
    expect(inside(scene.cursor, scene.focus)).toBe(true);
  });
});

describe("figure cards", () => {
  it("grow with the lines their value wraps to, up to three", () => {
    expect(figureLines("about 50.8x")).toBe(1);
    expect(figureLines("$96.2B, +106% YoY")).toBe(1);
    expect(figureLines("123456789012345678901234")).toBe(1);
    expect(figureLines("1234567890123456789012345")).toBe(2);
    expect(figureLines("$1.2T market cap by 2027 consensus")).toBe(2);
    expect(figureLines("a b c d e f g h i j k l m n o p q r s t u v w x y z a b c d e f g h i j k l")).toBe(3);
    expect(figureHeight("$1.2T market cap by 2027 consensus")).toBeGreaterThan(figureHeight("about 50.8x"));
  });
});
