// Camera math for an infinite canvas. screen = world * k + (x, y).
// Pure functions; the UI owns animation and input.

export interface Camera {
  x: number;
  y: number;
  k: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 4;
export const IDENTITY: Camera = { x: 0, y: 0, k: 1 };

const clampK = (k: number, min = ZOOM_MIN, max = ZOOM_MAX) => Math.min(max, Math.max(min, k));

export const screenToWorld = (c: Camera, sx: number, sy: number) => ({ x: (sx - c.x) / c.k, y: (sy - c.y) / c.k });
export const worldToScreen = (c: Camera, wx: number, wy: number) => ({ x: wx * c.k + c.x, y: wy * c.k + c.y });

export const panBy = (c: Camera, dx: number, dy: number): Camera => ({ x: c.x + dx, y: c.y + dy, k: c.k });

/** Zooms by `factor`, keeping the world point under screen point (sx, sy) fixed. */
export function zoomAt(c: Camera, sx: number, sy: number, factor: number, min = ZOOM_MIN, max = ZOOM_MAX): Camera {
  const k = clampK(c.k * factor, min, max);
  const w = screenToWorld(c, sx, sy);
  return { k, x: sx - w.x * k, y: sy - w.y * k };
}

/** Sets an absolute zoom, anchored at a screen point. */
export const zoomTo = (c: Camera, sx: number, sy: number, k: number) => zoomAt(c, sx, sy, k / c.k);

export interface FitOptions {
  pad?: number;
  /** above, where the canvas has its controls; `pad` if not given */
  topPad?: number;
  bottomPad?: number;
  /** never zoom in past this when fitting */
  maxK?: number;
  /** below this viewport width, keep text legible and left-align instead of fitting everything */
  narrowWidth?: number;
  narrowMinK?: number;
}

export function fitBounds(b: Bounds, vp: Size, o: FitOptions = {}): Camera {
  const { pad = 48, bottomPad = 70, maxK = 1.05, narrowWidth = 700, narrowMinK = 0.42 } = o;
  const bw = Math.max(1, b.x1 - b.x0);
  const bh = Math.max(1, b.y1 - b.y0);
  const topPad = o.topPad ?? pad;
  let k = Math.min((vp.width - pad * 2) / bw, (vp.height - topPad - bottomPad) / bh, maxK);
  const narrow = vp.width < narrowWidth;
  if (narrow) k = Math.max(k, narrowMinK);
  k = clampK(k);
  const x = narrow ? 20 - b.x0 * k : (vp.width - bw * k) / 2 - b.x0 * k;
  const y = topPad - b.y0 * k;
  return { x, y, k };
}

/** The world-space rectangle visible through the viewport. */
export function visibleRect(c: Camera, vp: Size): Bounds {
  const a = screenToWorld(c, 0, 0);
  const b = screenToWorld(c, vp.width, vp.height);
  return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
}

export const intersects = (r: { x: number; y: number; w: number; h: number }, b: Bounds, margin = 0) =>
  r.x + r.w >= b.x0 - margin && r.x <= b.x1 + margin && r.y + r.h >= b.y0 - margin && r.y <= b.y1 + margin;

/**
 * Interpolates between two cameras so the viewport centre moves linearly in world space
 * while zoom changes geometrically. Avoids the swoop of naive (x, y, k) lerping.
 */
export function interpolateCamera(a: Camera, b: Camera, vp: Size): (t: number) => Camera {
  const ca = screenToWorld(a, vp.width / 2, vp.height / 2);
  const cb = screenToWorld(b, vp.width / 2, vp.height / 2);
  const la = Math.log(a.k);
  const lb = Math.log(b.k);
  return (t) => {
    const k = Math.exp(la + (lb - la) * t);
    const cx = ca.x + (cb.x - ca.x) * t;
    const cy = ca.y + (cb.y - ca.y) * t;
    return { k, x: vp.width / 2 - cx * k, y: vp.height / 2 - cy * k };
  };
}

export const sameCamera = (a: Camera, b: Camera, eps = 0.01) =>
  Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps && Math.abs(a.k - b.k) < eps / 100;
