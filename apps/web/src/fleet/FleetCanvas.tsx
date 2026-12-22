// The fleet on a canvas: groups as frames, a tile per session, and an edge from each session down to the ones it
// started. The layout is core's (`fleetScene`); this draws it and moves the camera, the same camera the run canvas
// uses (scroll pans, pinch or ⌘-scroll zooms, drag pans).

import { type Bounds, type Fleet, fitBounds, fleetScene } from "@argus/core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CameraController } from "../canvas/camera.ts";
import { lodFor } from "../canvas/Viewport.tsx";
import { useApp } from "../engine/store.ts";
import { BranchGlyph, Tile } from "./Tile.tsx";

/** The panel's width, as `fleet.css` sets it. */
const PEEK_WIDTH = 380;

export function FleetCanvas({ fleet, now }: { fleet: Fleet; now: number }) {
  // the shape of the canvas, so the fleet is laid out to fill it; a small change is not worth a new layout
  const [aspect, setAspect] = useState(1.6);
  const scene = useMemo(() => fleetScene(fleet, aspect), [fleet, aspect]);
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
  /** the camera stays where you put it; until you move it, it frames the whole fleet */
  const moved = useRef(false);
  const boundsRef = useRef(scene.bounds);
  boundsRef.current = scene.bounds;

  useLayoutEffect(() => {
    const vp = vpRef.current;
    const world = worldRef.current;
    if (!vp || !world) return;
    const cam = new CameraController(vp, world);
    camRef.current = cam;
    const off = cam.subscribe((c, user) => {
      if (user) moved.current = true;
      // level of detail, set on the DOM directly, as the run canvas does
      const lod = lodFor(c.k);
      if (vp.dataset.lod !== lod) vp.dataset.lod = lod;
    });
    // the viewport gets its size after the first layout, and changes with the window: keep the fleet framed
    const ro = new ResizeObserver(() => {
      const next = vp.clientHeight ? Math.round((vp.clientWidth / vp.clientHeight) * 4) / 4 : 1.6;
      setAspect((cur) => (cur === next ? cur : next));
      if (!moved.current) frame(boundsRef.current, 0);
    });
    ro.observe(vp);
    return () => {
      off();
      ro.disconnect();
      cam.destroy();
      camRef.current = null;
    };
  }, [frame]);

  // frame the fleet when it first appears and whenever its shape changes, unless you have moved the camera
  const shape = `${scene.bounds.x1}x${scene.bounds.y1}:${scene.tiles.length}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refit on a new shape, not on every status change
  useEffect(() => {
    if (!moved.current) frame(scene.bounds, 0);
  }, [shape]);

  // a tile looked into may be under the panel that opened: bring it out, and leave the camera there
  const peek = useApp((s) => s.peek);
  useEffect(() => {
    const vp = vpRef.current;
    const cam = camRef.current;
    const tile = peek ? worldRef.current?.querySelector(`[data-session="${CSS.escape(peek)}"]`) : null;
    if (!vp || !cam || !tile) return;
    const r = tile.getBoundingClientRect();
    const v = vp.getBoundingClientRect();
    // on a phone the panel covers the lower part instead, and the tile is above it or one scroll away
    const panel = v.width > PEEK_WIDTH * 1.8 ? PEEK_WIDTH + 24 : 0;
    const dx = Math.min(0, v.right - panel - r.right) + Math.max(0, v.left + 16 - r.left);
    const dy = Math.min(0, v.bottom - 16 - r.bottom) + Math.max(0, v.top + 16 - r.top);
    if (!dx && !dy) return;
    moved.current = true;
    cam.animateTo({ ...cam.cam, x: cam.cam.x + dx, y: cam.cam.y + dy }, 300);
  }, [peek]);

  const fit = (what: "all" | "busy") => {
    moved.current = what === "busy";
    frame(what === "all" ? scene.bounds : scene.focus);
  };

  return (
    <div className="fleet-canvas">
      <div className="fleet-viewport" ref={vpRef} data-lod="full">
        <div className="fleet-world" ref={worldRef}>
          {scene.frames.map((f) => (
            <div
              key={f.key}
              className={`fleet-frame level-${f.level}`}
              style={{ left: f.x, top: f.y, width: f.w, height: f.h }}
            >
              <div className="fleet-frame-head">
                {f.level === 1 && <BranchGlyph />}
                <span className="fleet-frame-name">{f.name || (f.level === 1 ? "no branch" : "")}</span>
                <span className="fleet-n">{f.count}</span>
                {f.detail && <span className="fleet-path">{f.detail}</span>}
              </div>
            </div>
          ))}
          <svg className="fleet-edges" aria-hidden="true">
            {scene.edges.map((e) => (
              <path key={e.id} d={e.d} />
            ))}
          </svg>
          {scene.tiles.map((t) => (
            <div
              key={t.id}
              className="fleet-slot"
              style={{ transform: `translate(${t.x}px, ${t.y}px)`, width: t.w, height: t.h }}
            >
              <Tile f={t.item} now={now} within={t.within} />
            </div>
          ))}
        </div>
      </div>
      <div className="fleet-canvas-controls">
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
