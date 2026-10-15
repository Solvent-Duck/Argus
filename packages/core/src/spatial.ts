// A uniform grid over scene rectangles, for viewport culling and hit testing without scanning every node.

import type { Bounds } from "./camera.ts";

export interface Boxed {
  x: number;
  y: number;
  w: number;
  h: number;
}

export class SpatialIndex<T extends Boxed> {
  private cells = new Map<string, T[]>();
  private cell: number;
  readonly size: number;

  constructor(items: readonly T[], cell = 512) {
    this.cell = cell;
    this.size = items.length;
    for (const it of items) {
      const [cx0, cy0, cx1, cy1] = this.span(it.x, it.y, it.x + Math.max(it.w, 1), it.y + Math.max(it.h, 1));
      for (let cx = cx0; cx <= cx1; cx++)
        for (let cy = cy0; cy <= cy1; cy++) {
          const k = `${cx},${cy}`;
          const list = this.cells.get(k);
          if (list) list.push(it);
          else this.cells.set(k, [it]);
        }
    }
  }

  private span(x0: number, y0: number, x1: number, y1: number): [number, number, number, number] {
    const c = this.cell;
    return [Math.floor(x0 / c), Math.floor(y0 / c), Math.floor(x1 / c), Math.floor(y1 / c)];
  }

  /** Items whose rectangle meets `b` grown by `margin`, each once, in insertion order. */
  search(b: Bounds, margin = 0): T[] {
    const x0 = b.x0 - margin;
    const y0 = b.y0 - margin;
    const x1 = b.x1 + margin;
    const y1 = b.y1 + margin;
    const [cx0, cy0, cx1, cy1] = this.span(x0, y0, x1, y1);
    const seen = new Set<T>();
    for (let cx = cx0; cx <= cx1; cx++)
      for (let cy = cy0; cy <= cy1; cy++)
        for (const it of this.cells.get(`${cx},${cy}`) ?? [])
          if (!seen.has(it) && it.x + it.w >= x0 && it.x <= x1 && it.y + it.h >= y0 && it.y <= y1) seen.add(it);
    return [...seen];
  }

  /** The topmost item containing the point, if any (later items are drawn on top). */
  at(x: number, y: number): T | undefined {
    const list = this.cells.get(`${Math.floor(x / this.cell)},${Math.floor(y / this.cell)}`) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const it = list[i] as T;
      if (x >= it.x && x <= it.x + it.w && y >= it.y && y <= it.y + it.h) return it;
    }
    return undefined;
  }
}
