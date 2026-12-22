// Renders the scene inside the camera's world layer: edges (SVG), nodes (DOM), and the actors' cursors.
// Nodes outside the viewport (plus a margin) are not mounted.

import { type Bounds, intersects, type Scene, type SceneNode } from "@argus/core";
import { useLayoutEffect, useRef } from "react";
import { viewSelected, workspace } from "../engine/player.ts";
import { useApp } from "../engine/store.ts";
import { Cursor } from "./Cursor.tsx";
import { NodeView, type Point } from "./NodeView.tsx";

const CULL_MARGIN = 600;
const DASHED = new Set(["figure", "shared", "consult", "feed", "pending"]);
/** thoughts are zero-size anchors; give them the footprint of their bubble */
const footprint = (n: SceneNode) => (n.type === "thought" ? { x: n.x, y: n.y, w: 260, h: 80 } : n);

const hits = (urls: readonly string[], hl: ReadonlySet<string> | null) => !!hl && urls.some((u) => hl.has(u));

/** `near`: the card under the pointer, whose lines stand out. */
export function SceneView({ scene, visible, near }: { scene: Scene; visible: Bounds | null; near: string | null }) {
  const animate = useApp((s) => s.animate);
  const highlight = useApp((s) => s.highlight);
  useApp((s) => s.selected);
  useApp((s) => s.view);
  const selected = viewSelected();
  const solo = useApp((s) => s.solo);
  /** on the team canvas, everything but the solo agent's work fades */
  const dim = (agent: string | undefined) => !!solo && !!agent && agent !== solo;
  // Render reads these; a layout effect records what was shown, so StrictMode double renders agree.
  const seen = useRef(new Set<string>());
  const seenEdges = useRef(new Set<string>());
  const lastCursors = useRef(new Map<string, Point>());

  useLayoutEffect(() => {
    // rebuilding from the current scene also forgets ids that left it (rewinds), so they animate again
    seen.current = new Set(scene.nodes.map((n) => n.id));
    seenEdges.current = new Set(scene.edges.map((e) => e.id));
    lastCursors.current = new Map(scene.cursors.map((c) => [c.actor, { x: c.x, y: c.y }]));
  }, [scene]);

  // where a new node grows in from: its producer, or where its agent's cursor was before this update
  const enterFrom = (n: SceneNode): Point | null => {
    if (!animate || seen.current.has(n.id)) return null;
    const cursor = lastCursors.current.get(n.agent ?? scene.cursors[0]?.actor ?? "") ?? { x: -60, y: -120 };
    if (!n.from || n.from === "cursor") return cursor;
    const src = scene.byId.get(n.from);
    return src ? { x: src.x, y: src.y } : cursor;
  };

  // the grid index finds visible cards without scanning every node; thoughts are few and zero-size, so check them directly
  const nodes = visible
    ? [
        ...scene.index.search(visible, CULL_MARGIN),
        ...scene.nodes.filter((n) => n.type === "thought" && intersects(footprint(n), visible, CULL_MARGIN)),
      ]
    : scene.nodes;

  const roster = workspace.roster;

  return (
    <div className={`scene${highlight ? " hl-on" : ""}`}>
      <svg id="edges" aria-hidden="true">
        {scene.edges.map((e) => {
          const fresh = !seenEdges.current.has(e.id);
          const cls = `edge ${e.kind}${fresh && animate ? " draw" : ""}${hits(e.urls, highlight) ? " hl" : ""}${near && (e.from === near || e.to === near) ? " near" : ""}${dim(e.agent) ? " dim" : ""}`;
          return (
            <path
              key={e.id}
              className={cls}
              d={e.d}
              // a line that is dashed for good cannot also be drawn in by its dash
              pathLength={DASHED.has(e.kind) ? undefined : 1}
            />
          );
        })}
      </svg>
      <div id="nodes">
        {nodes.map((n) => (
          <NodeView
            key={n.id}
            node={n}
            enterFrom={enterFrom(n)}
            hl={hits(n.urls, highlight)}
            selected={selected === n.id}
            dim={dim(n.agent)}
          />
        ))}
        {scene.cursors.map((c) => {
          const who = roster.find((a) => a.id === c.actor);
          return (
            <Cursor
              key={c.actor}
              c={c}
              name={who?.name ?? c.actor}
              color={who?.color || "var(--agent)"}
              dim={dim(c.actor)}
            />
          );
        })}
      </div>
    </div>
  );
}
