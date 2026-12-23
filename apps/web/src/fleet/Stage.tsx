// The canvas the fleet is drawn on: it moves the camera, the same one the run canvas uses (scroll pans, pinch or
// ⌘-scroll zooms, drag pans), keeps what it shows framed until you move it, and brings out what you look into. It is
// where the levels join: arriving from further out it goes on moving in, arriving from inside something it starts from
// that and moves out, and zooming past either end by hand goes into what is under the pointer or back out.

import { type Bounds, fitBounds, zoomAt } from "@argus/core";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { CameraController, zoomedOut } from "../canvas/camera.ts";
import { lodFor } from "../canvas/Viewport.tsx";
import { arrival, type Left } from "../engine/levels.ts";
import { set, setFollowing, useApp } from "../engine/store.ts";

/** Where something is drawn, in the canvas's own terms; an agent's name stands for its whole row. */
function boundsOf(el: Element, vp: HTMLElement, cam: CameraController): Bounds {
  const [r, v] = [(el.closest(".row") ?? el).getBoundingClientRect(), vp.getBoundingClientRect()];
  const { x, y, k } = cam.cam;
  return {
    x0: (r.left - v.left - x) / k,
    y0: (r.top - v.top - y) / k,
    x1: (r.right - v.left - x) / k,
    y1: (r.bottom - v.top - y) / k,
  };
}

const ENTER_MS = 320;
const ARRIVE_MS = 480;
/** Close enough to be in something: it fills the canvas, or it is drawn this large. */
const INSIDE = { wide: 1.1, tall: 1.3, k: 2.2 };

/** What you came out of, as it is drawn here: the agent itself, else its branch, else its repository. */
function leftIn(world: Element, { session, branch, repo }: Left): Element | null {
  const find = (sel: string, v: string | undefined) =>
    v !== undefined ? world.querySelector(`[${sel}="${CSS.escape(v)}"]`) : null;
  return find("data-at", session && `agent/${session}`) ?? find("data-branch", branch) ?? find("data-repo", repo);
}
let enter: ((el: Element) => boolean) | null = null;

/** Moves the camera in on something drawn on the canvas, on the way into it; at once where there is no canvas. */
export async function zoomInto(el: Element): Promise<void> {
  if (!enter || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // zoomed in on it by hand already: there is no way left to go
  if (!enter(el)) return;
  await new Promise((r) => setTimeout(r, ENTER_MS));
}

export function Stage({
  of,
  bounds,
  focus,
  count,
  minK = 0.01,
  maxK = 1.05,
  onAspect,
  onLeave,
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
  /** and the closest */
  maxK?: number;
  /** the shape of the canvas, so what it shows is laid out to fill it; a small change is not worth a new layout */
  onAspect: (aspect: number) => void;
  /** back out, one level; missing at the top */
  onLeave?: () => void;
  children: ReactNode;
}) {
  const vpRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const camRef = useRef<CameraController | null>(null);
  /**
   * Frames an area. Unlike the run canvas, it zooms out as far as it takes even on a narrow screen: the point of
   * the fleet is to see all of it, and tiles stay readable as blocks.
   */
  const frame = useCallback(
    (b: Bounds, duration = 450) => {
      const vp = vpRef.current;
      if (!vp?.clientWidth || !Number.isFinite(b.x0)) return;
      camRef.current?.animateTo(
        fitBounds(b, { width: vp.clientWidth, height: vp.clientHeight }, { narrowMinK: 0, bottomPad: 64, maxK }),
        duration,
      );
    },
    [maxK],
  );
  /** Where it starts: never so far out that it cannot be read; then its top left, where its agents start. */
  const start = (): Bounds => {
    const vp = vpRef.current;
    if (!vp?.clientWidth) return bounds;
    const { x0, y0, x1, y1 } = bounds;
    return { x0, y0, x1: Math.min(x1, x0 + vp.clientWidth / minK), y1: Math.min(y1, y0 + vp.clientHeight / minK) };
  };
  /** the camera stays where you put it; until you move it, it frames the whole fleet */
  const moved = useRef(false);
  useEffect(() => {
    const into = (el: Element) => {
      const [vp, cam] = [vpRef.current, camRef.current];
      if (!vp || !cam) return false;
      moved.current = true;
      const to = fitBounds(boundsOf(el, vp, cam), cam.size, { narrowMinK: 0, maxK: 3 });
      if (to.k <= cam.cam.k) return false;
      cam.animateTo(to, ENTER_MS);
      return true;
    };
    enter = into;
    return () => {
      if (enter === into) enter = null;
    };
  }, []);
  /** what has been arrived at, and until when the camera is still on its way there */
  const arrived = useRef("");
  const settling = useRef(0);
  /** Goes to where it starts; the first time from where you were. */
  const home = () => {
    const [cam, world, vp, now] = [camRef.current, worldRef.current, vpRef.current, performance.now()];
    if (!cam || !world || !vp?.clientWidth) return;
    const from = arrived.current === of ? null : arrival();
    arrived.current = of;
    if (!from) return frame(start(), now < settling.current ? settling.current - now : 0);
    settling.current = now + ARRIVE_MS;
    frame(start(), 0);
    const { cam: end, size } = cam;
    const el = from.way === "out" ? leftIn(world, from.from) : null;
    if (from.way === "in") cam.set(zoomAt(end, size.width / 2, size.height / 2, 0.86));
    else if (el) cam.set(fitBounds(boundsOf(el, vp, cam), size, { narrowMinK: 0, maxK: 3 }));
    else cam.set(zoomAt(end, size.width / 2, size.height / 2, 1.3));
    cam.animateTo(end, ARRIVE_MS);
  };
  const homeRef = useRef(home);
  homeRef.current = home;

  /** A zoom by hand that goes past the end of this level. */
  const cross = (way: 1 | -1, p: { x: number; y: number }) => {
    const [cam, vp] = [camRef.current, vpRef.current];
    if (!cam || !vp) return;
    const { width, height } = cam.size;
    if (way < 0) {
      if (onLeave && zoomedOut(cam.cam.k, fitBounds(bounds, cam.size, { narrowMinK: 0, bottomPad: 64, maxK }).k))
        onLeave();
      return;
    }
    const v = vp.getBoundingClientRect();
    const door = document.elementFromPoint(v.left + p.x, v.top + p.y)?.closest<HTMLElement>("[data-into]");
    if (!door) return;
    const r = door.getBoundingClientRect();
    const inside =
      door.dataset.into === "fills"
        ? r.width > width * INSIDE.wide || r.height > height * INSIDE.tall
        : cam.cam.k > INSIDE.k;
    if (inside) door.click();
  };
  const crossRef = useRef(cross);
  crossRef.current = cross;

  useLayoutEffect(() => {
    const vp = vpRef.current;
    const world = worldRef.current;
    if (!vp || !world) return;
    const cam = new CameraController(vp, world);
    camRef.current = cam;
    cam.onZoom = (way, p) => crossRef.current(way, p);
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
      if (!moved.current) homeRef.current();
    });
    ro.observe(vp);
    return () => {
      off();
      ro.disconnect();
      cam.destroy();
      camRef.current = null;
    };
  }, [onAspect]);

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
      return el ? [boundsOf(el, vp, cam)] : [];
    });
    if (found.length) {
      moved.current = true;
      const v = vp.getBoundingClientRect();
      const panel = document.querySelector<HTMLElement>(".fleet-peek")?.offsetWidth ?? 0;
      const width = v.width - (panel < v.width ? panel : 0);
      cam.animateTo(
        fitBounds(
          {
            x0: Math.min(...found.map((b) => b.x0)),
            y0: Math.min(...found.map((b) => b.y0)),
            x1: Math.max(...found.map((b) => b.x1)),
            y1: Math.max(...found.map((b) => b.y1)),
          },
          { width, height: v.height },
          { topPad: 110, narrowMinK: found.length > 1 ? 0 : 0.6, maxK: found.length > 1 ? 1 : 1.2 },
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
    else if (!moved.current) home();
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
    // once the panel is laid out, which says how much of the canvas it covers, and the camera is where it was going
    const t = setTimeout(
      () => {
        const vp = vpRef.current;
        const cam = camRef.current;
        const picked = peek
          ? `[data-at="agent/${CSS.escape(peek)}"]`
          : '.ticket.selected, .repo-dot[aria-pressed="true"], .repo-file[aria-pressed="true"]';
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
      },
      Math.max(20, settling.current - performance.now()),
    );
    return () => clearTimeout(t);
  }, [peek, look]);

  const fit = (what: "all" | "busy") => {
    set({ going: [] });
    moved.current = what === "busy";
    frame(what === "all" ? bounds : focus);
  };

  const following = useApp((s) => !!s.following);
  const marks = lit.map((at) => `[data-at="${CSS.escape(at)}"]`).join(",");
  return (
    <div className="fleet-canvas">
      <div
        className="fleet-viewport"
        ref={vpRef}
        data-lod="full"
        onClickCapture={(e) => {
          // the end of a drag is not a click on what is under it
          if (camRef.current?.suppressClick) e.stopPropagation();
        }}
      >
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
        <button
          className="chipbtn"
          type="button"
          data-follow
          aria-pressed={following}
          onClick={() => setFollowing(!following)}
          title="Go to each document and ticket as an agent works on it. Moving the canvas yourself stops it."
        >
          {following ? "Following" : "Follow"}
        </button>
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
