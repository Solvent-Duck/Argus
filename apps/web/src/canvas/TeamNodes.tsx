// The team canvas's own nodes: each agent's territory header (who it is, what it is doing, and Follow / Solo /
// Hide), and the commons cards for sources more than one agent read.

import type { SceneNode } from "@argus/core";
import { Avatar } from "../chat/AgentBar.tsx";
import { workspace } from "../engine/player.ts";
import { followAgent, hideAgent, toggleSolo, useApp } from "../engine/store.ts";

type Territory = Extract<SceneNode, { type: "territory" }>;
type Commons = Extract<SceneNode, { type: "commons" }>;

const keep = (e: { stopPropagation(): void }) => e.stopPropagation();

export function TerritoryHead({ n }: { n: Territory }) {
  const solo = useApp((s) => s.solo);
  const followed = useApp((s) => s.follow && s.focus && s.followAgent === n.agent);
  const others = useApp((s) => workspace.roster.length - s.hidden.size > 1);
  return (
    <div className="territory-head">
      <Avatar agent={n} size={22} />
      <span className="name">{n.name}</span>
      {n.verb && <span className="status">{n.verb}</span>}
      <span className="actions">
        <button
          type="button"
          className="chipbtn"
          aria-pressed={followed}
          onPointerDown={keep}
          onClick={(e) => {
            e.stopPropagation();
            followAgent(n.agent);
          }}
          title={`Zoom in on what ${n.name} is doing and follow it`}
        >
          Follow
        </button>
        {others && (
          <>
            <button
              type="button"
              className="chipbtn"
              aria-pressed={solo === n.agent}
              onPointerDown={keep}
              onClick={(e) => {
                e.stopPropagation();
                toggleSolo(n.agent);
              }}
              title={solo === n.agent ? "Show every agent" : `Dim everyone but ${n.name}`}
            >
              Solo
            </button>
            <button
              type="button"
              className="chipbtn"
              onPointerDown={keep}
              onClick={(e) => {
                e.stopPropagation();
                hideAgent(n.agent);
              }}
              title={`Take ${n.name} off the team canvas`}
            >
              Hide
            </button>
          </>
        )}
      </span>
    </div>
  );
}

export function CommonsCard({ n }: { n: Commons }) {
  const roster = workspace.roster;
  const who = n.owners.map((id) => roster.find((a) => a.id === id) ?? { id, name: id, color: "" });
  return (
    <>
      <div className="lbl" title={n.title}>
        {n.title}
      </div>
      <div className="meta">
        <span className="domain">{n.domain}</span>
        <span className="owners" title={`Read by ${who.map((a) => a.name).join(", ")}`}>
          {who.map((a) => (
            <Avatar key={a.id} agent={a} size={14} />
          ))}
        </span>
      </div>
    </>
  );
}
