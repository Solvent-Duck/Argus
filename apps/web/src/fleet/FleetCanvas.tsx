// The fleet by task: groups as frames, a tile per session, and an edge from each session down to the ones it started.
// The layout is core's (`fleetScene`).

import { type Fleet, fleetScene } from "@argus/core";
import { useMemo, useState } from "react";
import { Stage } from "./Stage.tsx";
import { BranchGlyph, Tile } from "./Tile.tsx";

export function FleetCanvas({ fleet, now }: { fleet: Fleet; now: number }) {
  // the shape of the canvas, so the fleet is laid out to fill it; a small change is not worth a new layout
  const [aspect, setAspect] = useState(1.6);
  const scene = useMemo(() => fleetScene(fleet, aspect), [fleet, aspect]);

  return (
    <Stage of="tasks" bounds={scene.bounds} focus={scene.focus} count={scene.tiles.length} onAspect={setAspect}>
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
    </Stage>
  );
}
