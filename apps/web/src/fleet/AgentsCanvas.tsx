// The agents at work in a repository, or on one of its branches: each a row of what it read, committed and did since.
// It is what you see on going into the git tree; going into a row is that agent's own canvas.

import { agentRows, agentsShown, type RepoGroup, type RepoHistory, type TicketList } from "@argus/core";
import { useMemo, useState } from "react";
import { openRepo, toggleOpen, useApp } from "../engine/store.ts";
import { AgentRowView } from "./AgentRow.tsx";
import { Stage } from "./Stage.tsx";
import { useTrails } from "./useFleet.ts";

export function AgentsCanvas({
  group,
  history,
  of,
  tickets,
  now,
}: {
  /** the repository, with only the agents to show */
  group: RepoGroup;
  history: RepoHistory | null;
  of: string;
  tickets: TicketList | undefined;
  now: number;
}) {
  const [aspect, setAspect] = useState(1.6);
  const open = useApp((s) => s.unfolded);
  const peek = useApp((s) => s.peek);
  const show = useMemo(() => (peek ? [peek] : []), [peek]);
  const trails = useTrails(
    agentsShown(group, open, show).map((f) => f.session),
    now,
  );
  const { rows, more, moreAt, toggle, bounds } = useMemo(
    () => agentRows(group, trails, history, { open, show, aspect, tickets }),
    [group, trails, history, open, show, aspect, tickets],
  );
  return (
    <Stage
      of={of}
      bounds={bounds}
      focus={bounds}
      count={rows.length}
      minK={0.85}
      maxK={1.3}
      onAspect={setAspect}
      onLeave={() => openRepo(group.key)}
    >
      {rows.map((row) => (
        <AgentRowView key={row.f.session.id} row={row} repo={group.key} now={now} onToggle={toggleOpen} />
      ))}
      {more > 0 && (
        <button
          type="button"
          className="row-more"
          style={{ left: moreAt.x, top: moreAt.y }}
          aria-expanded={false}
          onClick={() => toggleOpen(toggle)}
        >
          {`${more} more ${more === 1 ? "agent" : "agents"}`}
        </button>
      )}
    </Stage>
  );
}
