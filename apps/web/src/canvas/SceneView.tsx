// Renders the scene inside the camera's world layer: edges (SVG), nodes (DOM), and the agent cursor.
// Nodes outside the viewport (plus a margin) are not mounted.

import { type Bounds, intersects, type Scene, type SceneNode } from "@argus/core";
import { useLayoutEffect, useRef } from "react";
import { agentName } from "../chat/agents.ts";
import { useApp } from "../engine/store.ts";
import { NodeView, type Point } from "./NodeView.tsx";

const CULL_MARGIN = 600;
/** thoughts are zero-size anchors; give them the footprint of their bubble */
const footprint = (n: SceneNode) => (n.type === "thought" ? { x: n.x, y: n.y, w: 260, h: 80 } : n);

const hits = (urls: readonly string[], hl: ReadonlySet<string> | null) => !!hl && urls.some((u) => hl.has(u));

export function SceneView({ scene, visible }: { scene: Scene; visible: Bounds | null }) {
  const animate = useApp((s) => s.animate);
  const highlight = useApp((s) => s.highlight);
  const selected = useApp((s) => s.selected);
  // Render reads these; a layout effect records what was shown, so StrictMode double renders agree.
  const seen = useRef(new Set<string>());
  const seenEdges = useRef(new Set<string>());
  const lastCursor = useRef<Point>({ x: -60, y: -120 });

  useLayoutEffect(() => {
    // rebuilding from the current scene also forgets ids that left it (rewinds), so they animate again
    seen.current = new Set(scene.nodes.map((n) => n.id));
    seenEdges.current = new Set(scene.edges.map((e) => e.id));
    lastCursor.current = { x: scene.cursor.x, y: scene.cursor.y };
  }, [scene]);

  // where a new node grows in from: its producer, or where the cursor was before this update
  const enterFrom = (n: SceneNode): Point | null => {
    if (!animate || seen.current.has(n.id)) return null;
    if (!n.from || n.from === "cursor") return lastCursor.current;
    const src = scene.byId.get(n.from);
    return src ? { x: src.x, y: src.y } : lastCursor.current;
  };

  // the grid index finds visible cards without scanning every node; thoughts are few and zero-size, so check them directly
  const nodes = visible
    ? [
        ...scene.index.search(visible, CULL_MARGIN),
        ...scene.nodes.filter((n) => n.type === "thought" && intersects(footprint(n), visible, CULL_MARGIN)),
      ]
    : scene.nodes;

  const agent = useApp((s) => s.agent);
  const cursorName = agentName(agent);

  return (
    <div className={`scene${highlight ? " hl-on" : ""}`}>
      <svg id="edges" aria-hidden="true">
        {scene.edges.map((e) => {
          const fresh = !seenEdges.current.has(e.id);
          const cls = `edge ${e.kind}${fresh && animate ? " draw" : ""}${hits(e.urls, highlight) ? " hl" : ""}`;
          return <path key={e.id} className={cls} d={e.d} pathLength={e.kind === "figure" ? undefined : 1} />;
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
          />
        ))}
        <div
          className="node cursor"
          style={{
            transform: `translate(${scene.cursor.x}px,${scene.cursor.y}px)`,
            opacity: scene.cursor.visible ? 1 : 0,
          }}
          aria-hidden="true"
        >
          <svg width="16" height="18" viewBox="0 0 16 18" aria-hidden="true">
            <path
              d="M1 1 L1 15 L5 11.3 L8 17 L10.6 15.8 L7.8 10.2 L13 10 Z"
              fill="var(--agent)"
              stroke="var(--card)"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </svg>
          <span className="who">{cursorName}</span>
        </div>
      </div>
    </div>
  );
}
