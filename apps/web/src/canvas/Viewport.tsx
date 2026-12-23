import { type Bounds, fitBounds, type Scene, type TeamScene, teamId } from "@argus/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { agentName } from "../chat/agents.ts";
import { revealControl } from "../chat/reveal.ts";
import { goTo, sourceClick } from "../engine/goto.ts";
import { arrival } from "../engine/levels.ts";
import { useSessionLinks } from "../engine/links.ts";
import { selectAgent, setFrame, viewScene, viewSelected, workspace } from "../engine/player.ts";
import { openSession } from "../engine/runs.ts";
import { followAgent as followOnTeam, get, set, setFollow, setHighlight, useApp } from "../engine/store.ts";
import { goOut, useWhere } from "../fleet/Path.tsx";
import { Inspector } from "../inspector/Inspector.tsx";
import { CanvasControls } from "./CanvasControls.tsx";
import { CameraController, isTyping, zoomedOut } from "./camera.ts";
import { Legend } from "./Legend.tsx";
import { SceneView } from "./SceneView.tsx";

/**
 * What the camera frames while following: the turn in hand at a size you can read, the active work, or one agent's
 * on the team canvas. The whole run is a button away.
 */
function framed(s: Scene): Bounds {
  const { focus, followAgent: followed } = get();
  if (!focus) return s.now;
  const t = followed ? (s as Partial<TeamScene>).territories?.find((x) => x.agent === followed) : undefined;
  return t ? t.focus : s.focus;
}

/** Following uses the width it has: what it frames is made to be read. */
const FOLLOW = { pad: 26, topPad: 52, bottomPad: 40, narrowMinK: 0.72 };

/** Quantise the visible rect so panning re-renders only when it crosses a tile edge. */
const TILE = 400;
/** Level of detail by zoom: full cards, labelled blocks below 50%, coloured pills below 20%. */
export const lodFor = (k: number): "full" | "block" | "pill" => (k < 0.2 ? "pill" : k < 0.5 ? "block" : "full");

/** Cards that do something of their own when pressed, or head a column; every other card shows itself in full. */
const WORDS = new Set(["colhead", "territory", "commons", "fold"]);

const quantise = (b: Bounds): Bounds => ({
  x0: Math.floor(b.x0 / TILE) * TILE,
  y0: Math.floor(b.y0 / TILE) * TILE,
  x1: Math.ceil(b.x1 / TILE) * TILE,
  y1: Math.ceil(b.y1 / TILE) * TILE,
});
const sameBounds = (a: Bounds | null, b: Bounds) =>
  !!a && a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1;

export function Viewport() {
  const rev = useApp((s) => s.rev);
  const vt = useApp((s) => s.vt);
  const animate = useApp((s) => s.animate);
  const follow = useApp((s) => s.follow);
  const focus = useApp((s) => s.focus);
  const mode = useApp((s) => s.mode);
  const watching = useApp((s) => s.watching);
  const asks = useApp((s) => s.asks);
  const vpRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const camRef = useRef<CameraController | null>(null);
  const [visible, setVisible] = useState<Bounds | null>(null);
  const [zoom, setZoom] = useState(1);
  const [near, setNear] = useState<string | null>(null);
  const [came] = useState(() => arrival()?.way);
  const { steps } = useWhere();
  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  useSessionLinks();
  const links = useApp((s) => s.links);
  void links;

  // the scene is cached by rev (and frame state) in the player; vt only matters when a thought bubble expires
  const frames = useApp((s) => s.frames);
  const view = useApp((s) => s.view);
  const hidden = useApp((s) => s.hidden);
  const followAgent = useApp((s) => s.followAgent);
  void rev;
  void vt;
  void frames;
  void view;
  void hidden;
  const scene = viewScene();

  useLayoutEffect(() => {
    const vp = vpRef.current;
    const world = worldRef.current;
    if (!vp || !world) return;
    const cam = new CameraController(vp, world);
    camRef.current = cam;
    // zoomed out past the whole run, you are back among the agents it is one of
    cam.onZoom = (way) => {
      if (way < 0 && zoomedOut(cam.cam.k, fitBounds(viewScene().bounds, cam.size).k)) goOut(stepsRef.current);
    };
    let raf = 0;
    const off = cam.subscribe((c, user) => {
      if (user && get().follow) set({ follow: false });
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const q = quantise(cam.visible);
        setVisible((prev) => (sameBounds(prev, q) ? prev : q));
        setZoom(c.k);
        // level of detail, set on the DOM directly: CSS drops text that would only be noise at this zoom
        const lod = lodFor(c.k);
        if (vp.dataset.lod !== lod) vp.dataset.lod = lod;
        if (lod === "block") vp.style.setProperty("--zoom", c.k.toFixed(2));
      });
    });
    const ro = new ResizeObserver(() => {
      if (get().follow) cam.fit(framed(viewScene()), 0, FOLLOW);
      setVisible(quantise(cam.visible));
    });
    ro.observe(vp);
    return () => {
      off();
      ro.disconnect();
      cancelAnimationFrame(raf);
      cam.destroy();
      camRef.current = null;
    };
  }, []);

  // follow the work: refit after each change while following (focus mode frames just the active part)
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus and the followed agent change what `framed` picks
  useEffect(() => {
    if (!follow) return;
    const target = framed(scene);
    const t = setTimeout(() => camRef.current?.fit(target, animate ? 650 : 0, FOLLOW), animate ? 80 : 0);
    return () => clearTimeout(t);
  }, [scene, follow, focus, followAgent, animate]);

  // bring a card that was gone to into the part of the canvas the inspector leaves clear
  const reveal = useApp((s) => s.reveal);
  useEffect(() => {
    const cam = camRef.current;
    if (!reveal || !cam) return;
    const id = get().view === "team" ? teamId(get().agent, reveal.id) : reveal.id;
    const n = viewScene().byId.get(id);
    if (!n) return;
    const { width, height } = cam.size;
    const k = Math.max(cam.cam.k, 0.75);
    const clear = width > 700 ? width - 400 : width;
    cam.animateTo({ k, x: clear / 2 - (n.x + n.w / 2) * k, y: height * 0.4 - (n.y + Math.min(n.h, 200) / 2) * k }, 450);
  }, [reveal]);

  const followNow = useCallback(() => {
    setFollow(false);
    camRef.current?.fit(framed(viewScene()), 650, FOLLOW);
  }, []);
  const fit = useCallback(() => {
    set({ follow: false });
    camRef.current?.fit(viewScene().bounds);
  }, []);
  const focusActive = useCallback(() => {
    setFollow(true);
    camRef.current?.fit(viewScene().focus);
  }, []);

  const zoomToSelection = useCallback(() => {
    const id = viewSelected();
    const n = id ? viewScene().byId.get(id) : undefined;
    if (!n || !camRef.current) return;
    set({ follow: false });
    camRef.current.fit({
      x0: n.x - 80,
      y0: n.y - 80,
      x1: n.x + Math.max(n.w, 200) + 80,
      y1: n.y + Math.max(n.h, 60) + 80,
    });
  }, []);

  // Figma-style shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      const cam = camRef.current;
      if (!cam) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.shiftKey && e.code === "Digit1") fit();
      else if (e.shiftKey && e.code === "Digit2") zoomToSelection();
      else if (e.shiftKey && e.code === "Digit3") focusActive();
      else if ((e.shiftKey && e.code === "Digit0") || (mod && e.code === "Digit0")) {
        set({ follow: false });
        cam.zoomToScale(1);
      } else if ((mod && (e.key === "=" || e.key === "+")) || (!mod && e.key === "+")) {
        set({ follow: false });
        cam.zoomBy(1.25);
      } else if ((mod && e.key === "-") || (!mod && e.key === "-")) {
        set({ follow: false });
        cam.zoomBy(0.8);
      } else if (e.key === "Escape") set({ selected: null });
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fit, zoomToSelection, focusActive]);

  // hover a card to light up the sentences it fed; click to select
  const nodeAt = (t: EventTarget | null) => {
    const el = (t as HTMLElement | null)?.closest?.<HTMLElement>(".node[data-id]");
    return el ? viewScene().byId.get(el.dataset.id ?? "") : undefined;
  };
  const onOver = (e: { target: EventTarget | null }) => {
    const n = nodeAt(e.target);
    setNear(n?.id ?? null);
    if (!n) return setHighlight(null);
    if (n.type === "query" || n.type === "choice" || !n.urls.length) return;
    setHighlight(n.urls);
  };
  const onClick = (e: React.MouseEvent) => {
    const cam = camRef.current;
    if (cam?.suppressClick) {
      cam.suppressClick = false;
      return;
    }
    const n = nodeAt(e.target);
    // a folded stretch opens, and an open one folds; a session it started, or that started it, opens in its place
    const key = (e.target as HTMLElement).closest?.<HTMLElement>("[data-toggle]")?.dataset;
    if (key?.toggle) {
      setFrame(key.toggle, key.open !== "true");
      // closed from the end of a long list, its card is somewhere above: go back to it
      const card = viewScene().byId.get(key.toggle);
      if (cam && card && key.open === "true" && !get().follow) {
        const top = card.y * cam.cam.k + cam.cam.y;
        if (top < 0) cam.animateTo({ ...cam.cam, y: cam.cam.y - top + 80 }, 250);
      }
      return;
    }
    const session = (e.target as HTMLElement).closest?.<HTMLElement>("[data-session]")?.dataset.session;
    if (session) return void openSession(session);
    const link = (e.target as HTMLElement).closest?.<HTMLAnchorElement>("a[href]");
    if (link) return sourceClick(e, link.getAttribute("href") ?? "");
    // the panel over the canvas has its own controls: a click there is not one beside every card
    if ((e.target as HTMLElement).closest?.(".inspector")) return;
    if (n?.type === "territory") return followOnTeam(n.agent);
    if (n?.type === "commons") {
      // the source, in the work of the first agent that read it
      const owner = n.owners[0] ?? get().agent;
      set({ agent: owner });
      const s = workspace.peek(owner).state.srcByUrl.get(n.url);
      return void (s && goTo(s.id));
    }
    const selectable = n && !WORDS.has(n.type);
    // on the team canvas a card belongs to an agent: select it in that agent's own terms, and address that agent
    if (n?.agent) set({ agent: n.agent, selected: selectable ? (n.ref ?? n.id) : null });
    else set({ selected: selectable ? n.id : null });
    // a card the agent is blocked on: take the user to its question or approval in the chat
    if (n?.type === "call" && n.waiting) revealControl(n.waiting);
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    if (nodeAt(e.target)) zoomToSelection();
  };

  // every agent's open requests, not just the one on the canvas
  const waiting =
    mode === "live"
      ? workspace
          .agentIds()
          .flatMap((agent) =>
            [...workspace.peek(agent).state.controls.values()]
              .filter((c) => c.status === "pending")
              .map((c) => ({ agent, id: c.id })),
          )
      : [];
  if (mode === "live" && watching) for (const w of asks) waiting.push({ agent: get().agent, id: w.id });
  const waitingWho = [...new Set(waiting.map((w) => agentName(w.agent)))];

  return (
    <section
      id="viewport"
      ref={vpRef}
      data-came={came}
      aria-roledescription="canvas"
      aria-label="Agent work canvas"
      onMouseOver={onOver}
      onFocus={onOver}
      onMouseLeave={() => {
        setNear(null);
        setHighlight(null);
      }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      <div id="world" ref={worldRef}>
        <SceneView scene={scene} visible={visible} near={near} />
      </div>
      <CanvasControls
        zoom={zoom}
        follow={follow}
        focus={focus}
        onFollow={followNow}
        onFit={fit}
        onFocus={focusActive}
        onZoom={(f) => {
          set({ follow: false });
          camRef.current?.zoomBy(f);
        }}
      />
      <Legend />
      <Inspector />
      {waiting.length > 0 && (
        <div className="waiting-banner" role="status">
          {waitingWho.length > 1
            ? `${waitingWho.join(" and ")} are waiting for you`
            : waiting.length === 1
              ? `${waitingWho[0]} is waiting for you`
              : `${waitingWho[0]} is waiting on ${waiting.length} answers`}
          <button
            type="button"
            onClick={() => {
              const first = waiting[0];
              if (!first) return;
              selectAgent(first.agent);
              requestAnimationFrame(() => revealControl(first.id));
            }}
          >
            Review
          </button>
        </div>
      )}
    </section>
  );
}
