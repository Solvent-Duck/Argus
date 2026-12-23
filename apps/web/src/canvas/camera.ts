// Camera controller: owns pan/zoom input and writes the world transform straight to the DOM,
// so camera motion never goes through React. Input model follows Figma:
//   trackpad two-finger scroll / mouse wheel  -> pan (shift + wheel pans horizontally)
//   pinch, or ctrl/cmd + wheel                -> zoom at the pointer
//   drag with left, middle, or space held      -> pan
//   two-finger touch                           -> pan + pinch zoom

import {
  type Bounds,
  type Camera,
  type FitOptions,
  fitBounds,
  IDENTITY,
  interpolateCamera,
  panBy,
  type Size,
  sameCamera,
  visibleRect,
  ZOOM_MIN,
  zoomAt,
  zoomTo,
} from "@argus/core";
import { zoomHeld } from "../engine/levels.ts";

/** Zoomed out until what is drawn is this small a part of what fits, you are on your way out of it. */
export const zoomedOut = (k: number, fit: number) => k <= Math.max(fit * 0.6, ZOOM_MIN * 1.01);

type Listener = (cam: Camera, userInitiated: boolean) => void;

const GRID = 20;
const DRAG_THRESHOLD = 3;

export class CameraController {
  cam: Camera = IDENTITY;
  private viewport: HTMLElement;
  private world: HTMLElement;
  private listeners = new Set<Listener>();
  private anim = 0;
  /** where a running animation is going: a second press of a zoom button starts from there, not from midway */
  private goal: Camera | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: { dist: number; cx: number; cy: number } | null = null;
  private drag: { id: number; x: number; y: number; moved: boolean } | null = null;
  private spaceHeld = false;
  private reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  private cleanup: (() => void)[] = [];
  /** true for one click after a drag, so the click does not also select */
  suppressClick = false;

  /** told of each zoom made by hand, and where: past some point it goes into what is there, or back out */
  onZoom: ((way: 1 | -1, at: { x: number; y: number }) => void) | null = null;

  constructor(viewport: HTMLElement, world: HTMLElement) {
    this.viewport = viewport;
    this.world = world;
    const on = <K extends keyof HTMLElementEventMap>(
      el: HTMLElement | Window,
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ) => {
      el.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => el.removeEventListener(type, fn as EventListener, opts));
    };
    on(viewport, "wheel", this.onWheel, { passive: false });
    on(viewport, "pointerdown", this.onPointerDown);
    on(viewport, "pointermove", this.onPointerMove);
    on(viewport, "pointerup", this.onPointerUp);
    on(viewport, "pointercancel", this.onPointerUp);
    on(window, "keydown", (e: KeyboardEvent) => {
      if (e.code === "Space" && !isTyping(e)) {
        this.spaceHeld = true;
        viewport.classList.add("hand");
      }
    });
    on(window, "keyup", (e: KeyboardEvent) => {
      if (e.code === "Space") {
        this.spaceHeld = false;
        viewport.classList.remove("hand");
      }
    });
    // Safari pinch gestures arrive as gesture events rather than ctrl+wheel
    on(viewport, "gesturestart" as keyof HTMLElementEventMap, (e: Event) => e.preventDefault());
    this.apply();
  }

  destroy(): void {
    cancelAnimationFrame(this.anim);
    for (const fn of this.cleanup) fn();
    this.listeners.clear();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get size(): Size {
    return { width: this.viewport.clientWidth, height: this.viewport.clientHeight };
  }

  get visible(): Bounds {
    return visibleRect(this.cam, this.size);
  }

  set(cam: Camera, userInitiated = false): void {
    if (userInitiated) {
      cancelAnimationFrame(this.anim);
      this.goal = null;
    }
    this.cam = cam;
    this.apply();
    for (const fn of this.listeners) fn(cam, userInitiated);
  }

  animateTo(target: Camera, duration = 650): void {
    cancelAnimationFrame(this.anim);
    this.goal = null;
    if (this.reducedMotion || duration <= 0 || sameCamera(this.cam, target)) {
      this.set(target);
      return;
    }
    const lerp = interpolateCamera(this.cam, target, this.size);
    const t0 = performance.now();
    this.goal = target;
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / duration);
      this.set(lerp(1 - (1 - p) ** 3));
      if (p < 1) this.anim = requestAnimationFrame(step);
      else this.goal = null;
    };
    this.anim = requestAnimationFrame(step);
  }

  fit(b: Bounds, duration = 650, o: FitOptions = {}): void {
    const s = this.size;
    if (!s.width || !Number.isFinite(b.x0)) return;
    this.animateTo(fitBounds(b, s, o), duration);
  }

  zoomBy(factor: number, duration = 200): void {
    const s = this.size;
    this.animateTo(zoomAt(this.goal ?? this.cam, s.width / 2, s.height / 2, factor), duration);
  }

  zoomToScale(k: number, duration = 250): void {
    const s = this.size;
    this.animateTo(zoomTo(this.goal ?? this.cam, s.width / 2, s.height / 2, k), duration);
  }

  private apply(): void {
    const { x, y, k } = this.cam;
    this.world.style.transform = `translate3d(${x}px,${y}px,0) scale(${k})`;
    // far out the dots are thinned, or they would run together into a flat tint
    const grid = GRID * k * 2 ** Math.max(0, Math.ceil(Math.log2(10 / (GRID * k))));
    this.viewport.style.backgroundSize = `${grid}px ${grid}px`;
    this.viewport.style.backgroundPosition = `${x}px ${y}px`;
    this.viewport.style.setProperty("--zoom", String(k));
  }

  private local(e: { clientX: number; clientY: number }) {
    const r = this.viewport.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onWheel = (e: WheelEvent) => {
    if ((e.target as HTMLElement).closest(".overlay, #legend, .noscroll")) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.size.height : 1;
    const dx = e.deltaX * unit;
    const dy = e.deltaY * unit;
    if (zoomHeld()) return;
    if (e.ctrlKey || e.metaKey) {
      const p = this.local(e);
      // pinch sends small deltas; a ctrl+wheel notch sends ~100, so cap each step
      const step = Math.max(-50, Math.min(50, dy));
      this.set(zoomAt(this.cam, p.x, p.y, Math.exp(-step * 0.01)), true);
      if (dy) this.onZoom?.(dy < 0 ? 1 : -1, p);
    } else if (e.shiftKey && !dx) {
      this.set(panBy(this.cam, -dy, 0), true);
    } else {
      this.set(panBy(this.cam, -dx, -dy), true);
    }
  };

  private onPointerDown = (e: PointerEvent) => {
    this.suppressClick = false;
    if ((e.target as HTMLElement).closest("button, a, select, input, textarea, .overlay, #legend")) return;
    if (e.button !== 0 && e.button !== 1) return;
    this.pointers.set(e.pointerId, this.local(e));
    // capture only once a gesture starts, so a plain click still lands on the card under the pointer
    if (this.pointers.size === 2) {
      for (const id of this.pointers.keys()) this.viewport.setPointerCapture(id);
      const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      this.drag = null;
    } else {
      const p = this.local(e);
      this.drag = { id: e.pointerId, x: p.x, y: p.y, moved: this.spaceHeld || e.button === 1 };
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.pointers.has(e.pointerId)) return;
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    if (this.pinch && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const zoomed = zoomAt(
        panBy(this.cam, cx - this.pinch.cx, cy - this.pinch.cy),
        cx,
        cy,
        dist / (this.pinch.dist || dist),
      );
      const way = dist - this.pinch.dist;
      this.pinch = { dist, cx, cy };
      this.set(zoomed, true);
      if (way && !zoomHeld()) this.onZoom?.(way > 0 ? 1 : -1, { x: cx, y: cy });
      return;
    }
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moved && Math.hypot(p.x - d.x, p.y - d.y) < DRAG_THRESHOLD) return;
    if (!d.moved) this.viewport.classList.add("grabbing");
    if (!this.viewport.hasPointerCapture(e.pointerId)) this.viewport.setPointerCapture(e.pointerId);
    d.moved = true;
    this.set(panBy(this.cam, p.x - d.x, p.y - d.y), true);
    d.x = p.x;
    d.y = p.y;
  };

  private onPointerUp = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    if (this.drag?.id === e.pointerId) {
      this.suppressClick = this.drag.moved;
      this.drag = null;
      this.viewport.classList.remove("grabbing");
    }
  };
}

export const isTyping = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
};
