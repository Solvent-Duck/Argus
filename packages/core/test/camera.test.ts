import { describe, expect, it } from "vitest";
import { fitBounds, IDENTITY, interpolateCamera, screenToWorld, visibleRect, ZOOM_MAX, zoomAt } from "../src/index.ts";

describe("camera", () => {
  it("zoomAt keeps the point under the pointer fixed", () => {
    const c = zoomAt({ x: 30, y: -20, k: 0.8 }, 400, 300, 1.7);
    const before = screenToWorld({ x: 30, y: -20, k: 0.8 }, 400, 300);
    const after = screenToWorld(c, 400, 300);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it("clamps zoom", () => {
    expect(zoomAt(IDENTITY, 0, 0, 1000).k).toBe(ZOOM_MAX);
  });

  it("fits bounds inside the viewport", () => {
    const vp = { width: 1200, height: 800 };
    const b = { x0: -100, y0: -200, x1: 1500, y1: 900 };
    const c = fitBounds(b, vp);
    const r = visibleRect(c, vp);
    expect(r.x0).toBeLessThanOrEqual(b.x0);
    expect(r.x1).toBeGreaterThanOrEqual(b.x1);
    expect(r.y0).toBeLessThanOrEqual(b.y0);
  });

  it("interpolates between endpoints", () => {
    const vp = { width: 800, height: 600 };
    const a = { x: 0, y: 0, k: 1 };
    const b = { x: -400, y: 200, k: 2 };
    const f = interpolateCamera(a, b, vp);
    expect(f(0).k).toBeCloseTo(1);
    expect(f(1).x).toBeCloseTo(-400);
    expect(f(1).y).toBeCloseTo(200);
    expect(f(0.5).k).toBeCloseTo(Math.SQRT2);
  });
});
