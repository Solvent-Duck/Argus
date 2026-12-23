// The canvas the fleet is drawn on: it moves the camera, the same one the run canvas uses (scroll pans, pinch or
// ⌘-scroll zooms, drag pans), keeps what it shows framed until you move it, and brings out what you look into.

import { type Bounds, fitBounds } from "@argus/core";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { CameraController } from "../canvas/camera.ts";
import { lodFor } from "../canvas/Viewport.tsx";
import { set, useApp } from "../engine/store.ts";

export function Stage({
  of,
  bounds,
  focus,
  count,
  minK = 0.01,
  onAspect,
  children,
}: {
  /** what is shown: a change of it is framed even after you moved the camera */
  of: string;
  bounds: Bounds;
  /** the part that is working or waiting */
  focus: Bounds;
  /** how many things it holds, so that one more is framed too */
  count: number;
  /** the furthest out it starts */
  minK?: number;
  /** the shape of the canvas, so what it shows is laid out to fill it; a small change is not worth a new layout */
  onAspect: (aspect: number) => void;
  children: ReactNode;
}) {
  const vpRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const camRef = useRef<CameraController | null>(null);
  /**
   * Frames an area. Unlike the run canvas, it zooms out as far as it takes even on a narrow screen: the point of
   * the fleet is to see all of it, and tiles stay readable as blocks.
   */
  const frame = useCallback((b: Bounds, duration = 450) => {
    const vp = vpRef.current;
    if (!vp?.clientWidth || !Number.isFinite(b.x0)) return;
    camRef.current?.animateTo(
      fitBounds(b, { width: vp.clientWidth, height: vp.clientHeight }, { narrowMinK: 0, bottomPad: 64 }),
      duration,
    );
  }, []);
  /** Where it starts: never so far out that it cannot be read; then its top and newest end, where the sessions are. */
  const start = (): Bounds => {
    const vp = vpRef.current;
    if (!vp?.clientWidth) return bounds;
    const { x0, y0, x1, y1 } = bounds;
    return { x0: Math.max(x0, x1 - vp.clientWidth / minK), y0, x1, y1: Math.min(y1, y0 + vp.clientHeight / minK) };
  };
  /** the camera stays where you put it; until you move it, it frames the whole fleet */
  const moved = useRef(false);
  const startRef = useRef(start);
  startRef.current = start;

  useLayoutEffect(() => {
    const vp = vpRef.current;
    const world = worldRef.current;
    if (!vp || !world) return;
    const cam = new CameraController(vp, world);
    camRef.current = cam;
    const off = cam.subscribe((c, user) => {
      if (user) {
        moved.current = true;
        if (useApp.getState().going.length) set({ going: [] });
      }
      // level of detail, set on the DOM directly, as the run canvas does
      const lod = lodFor(c.k);
      if (vp.dataset.lod !== lod) vp.dataset.lod = lod;
    });
    // the viewport gets its size after the first layout, and changes with the window: keep the fleet framed
    const ro = new ResizeObserver(() => {
      const next = vp.clientHeight ? Math.round((vp.clientWidth / vp.clientHeight) * 4) / 4 : 1.6;
      onAspect(next);
      if (!moved.current) frame(startRef.current(), 0);
    });
    ro.observe(vp);
    return () => {
      off();
      ro.disconnect();
      cam.destroy();
      camRef.current = null;
    };
  }, [frame, onAspect]);

  // where the navigator goes: framed as soon as it is drawn, and again as what is around it loads and moves it
  const going = useApp((s) => s.going);
  const lit = useApp((s) => s.lit);
  /** Frames what it goes to, clear of the panel beside it; false while some of it is still to be drawn. */
  const take = (): boolean => {
    const [vp, cam, world] = [vpRef.current, camRef.current, worldRef.current];
    if (!vp || !cam || !world) return false;
    const found = going.flatMap((at) => {
      // an agent is drawn on its branch and as a row, the row last: that says more of it
      const el = [...world.querySelectorAll(`[data-at="${CSS.escape(at)}"]`)].at(-1);
      return el ? [(el.closest(".row") ?? el).getBoundingClientRect()] : [];
    });
    if (found.length) {
      moved.current = true;
      const v = vp.getBoundingClientRect();
      const { x, y, k } = cam.cam;
      const at = (r: DOMRect) => ({
        x0: (r.left - v.left - x) / k,
        y0: (r.top - v.top - y) / k,
        x1: (r.right - v.left - x) / k,
        y1: (r.bottom - v.top - y) / k,
      });
      const all = found.map(at);
      const panel = document.querySelector<HTMLElement>(".fleet-peek")?.offsetWidth ?? 0;
      const width = v.width - (panel < v.width ? panel : 0);
      cam.animateTo(
        fitBounds(
          {
            x0: Math.min(...all.map((b) => b.x0)),
            y0: Math.min(...all.map((b) => b.y0)),
            x1: Math.max(...all.map((b) => b.x1)),
            y1: Math.max(...all.map((b) => b.y1)),
          },
          { width, height: v.height },
          { topPad: 110, narrowMinK: found.length > 1 ? 0 : 0.6 },
        ),
        450,
      );
    }
    return found.length === going.length;
  };
  const takeRef = useRef(take);
  takeRef.current = take;
  useEffect(() => {
    if (!going.length) return;
    // the repository, its panel and what was folded take a moment to be drawn
    let tries = 0;
    const t = setInterval(() => {
      if (takeRef.current() || ++tries > 25) clearInterval(t);
    }, 120);
    return () => clearInterval(t);
  }, [going]);

  // frame the fleet when it first appears and whenever its shape changes, unless you have moved the camera
  const shape = `${of}:${bounds.x1}x${bounds.y1}:${count}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refit on a new shape, not on every status change
  useEffect(() => {
    if (going.length) take();
    else if (!moved.current) frame(start(), 0);
  }, [shape]);
  // another set of things to look at is framed afresh
  const shown = useRef(of);
  if (shown.current !== of) {
    shown.current = of;
    moved.current = false;
  }

  // what is looked into may be under the panel that opened: bring it out, and leave the camera there
  const peek = useApp((s) => s.peek);
  const look = useApp((s) => s.look);
  useEffect(() => {
    if ((!peek && !look) || useApp.getState().going.length) return;
    // once the panel is laid out, which says how much of the canvas it covers
    const frame = requestAnimationFrame(() => {
      const vp = vpRef.current;
      const cam = camRef.current;
      const picked = peek
        ? `[data-at="agent/${CSS.escape(peek)}"]`
        : '.ticket.selected, .repo-dot[aria-pressed="true"]';
      const tiles = [...(worldRef.current?.querySelectorAll(picked) ?? [])];
      const panel = document.querySelector<HTMLElement>(".fleet-peek");
      if (!vp || !cam || !tiles[0] || !panel) return;
      const v = vp.getBoundingClientRect();
      // it can be drawn twice, on its branch and as a row: the one you are looking at
      const inView = tiles.find((t) => {
        const r = t.getBoundingClientRect();
        return r.right > v.left && r.left < v.right && r.bottom > v.top && r.top < v.bottom;
      });
      const r = (inView ?? tiles.at(-1) ?? tiles[0]).getBoundingClientRect();
      // beside the canvas, or on a phone over the lower part of it: as much as it may take, since it is still
      // short now and grows as the session loads
      const beside = panel.offsetWidth < v.width;
      const canvas = document.querySelector("#fleet")?.clientHeight ?? 0;
      const right = v.right - 16 - (beside ? panel.offsetWidth : 0);
      const bottom =
        v.bottom - 16 - (beside ? 0 : Number.parseFloat(getComputedStyle(panel).maxHeight) * 0.01 * canvas);
      const dx = Math.min(0, right - r.right) + Math.max(0, v.left + 16 - r.left);
      const dy = Math.min(0, bottom - r.bottom) + Math.max(0, v.top + 16 - r.top);
      if (!dx && !dy) return;
      moved.current = true;
      cam.animateTo({ ...cam.cam, x: cam.cam.x + dx, y: cam.cam.y + dy }, 300);
    });
    return () => cancelAnimationFrame(frame);
  }, [peek, look]);

  const fit = (what: "all" | "busy") => {
    set({ going: [] });
    moved.current = what === "busy";
    frame(what === "all" ? bounds : focus);
  };

  const marks = lit.map((at) => `[data-at="${CSS.escape(at)}"]`).join(",");
  return (
    <div className="fleet-canvas">
      <div className="fleet-viewport" ref={vpRef} data-lod="full">
        {/* what opens in place opens under your eyes: the camera stays */}
        <div
          className="fleet-world"
          ref={worldRef}
          onClickCapture={(e) => {
            if ((e.target as HTMLElement).closest("[aria-expanded]")) moved.current = true;
          }}
        >
          {children}
        </div>
      </div>
      {lit.length > 0 && (
        <style>{`
          :is(${marks}) { outline: 2px solid var(--agent); outline-offset: 3px; border-radius: 6px }
          /* a row's branch lies over its head, where a line would cross it */
          .row-head:is(${marks}) { outline: none; background: color-mix(in srgb, var(--agent) 22%, transparent) }
        `}</style>
      )}
      <div className="fleet-canvas-controls">
        {lit.length > 0 && (
          <button className="chipbtn" type="button" onClick={() => set({ lit: [] })}>
            {`Clear ${lit.length} marks`}
          </button>
        )}
        <button className="chipbtn" type="button" onClick={() => fit("all")} title="Frame the whole fleet">
          Fit
        </button>
        <button
          className="chipbtn"
          type="button"
          onClick={() => fit("busy")}
          title="Frame the sessions that are working or waiting"
        >
          Active
        </button>
      </div>
    </div>
  );
}
