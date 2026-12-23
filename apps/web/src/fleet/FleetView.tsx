// The Fleet: every session at once, whoever started it (Argus, or an agent in a terminal reporting through its
// hooks). It opens on a canvas of every repository as its git tree, with the sessions at the end of their branches; by
// task, the canvas shows each swarm as a tree instead. A board has the same groups as lists. It is drawn from the bridge's session summaries, so it costs the same whether a
// session has ten events or ten thousand; a session's events load when its tile is opened.

import {
  addresses,
  type Fleet,
  type FleetGrouping,
  type FleetSession,
  repoGroups,
  type SessionSummary,
} from "@argus/core";
import { useEffect, useMemo, useState } from "react";
import { ThemeButton } from "../canvas/CanvasControls.tsx";
import { api } from "../engine/api.ts";
import { openRepo, set, setView, useApp } from "../engine/store.ts";
import { FleetCanvas } from "./FleetCanvas.tsx";
import { LookPanel } from "./LookPanel.tsx";
import { Peek } from "./Peek.tsx";
import { RepoCanvas } from "./RepoCanvas.tsx";
import { BranchGlyph, Tile } from "./Tile.tsx";
import { useFleet, useHistories, useTickets } from "./useFleet.ts";

type Look = "canvas" | "board";
const stored = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
};
const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* still applies for this visit */
  }
};

/** A session on the fleet by id, with the one that started it. */
function find(fleet: Fleet, id: string | null): { f: FleetSession; parent?: SessionSummary } | null {
  const walk = (list: FleetSession[], parent?: SessionSummary): { f: FleetSession; parent?: SessionSummary } | null => {
    for (const f of list) {
      if (f.session.id === id) return { f, ...(parent ? { parent } : {}) };
      const below = walk(f.children, f.session);
      if (below) return below;
    }
    return null;
  };
  return id ? walk(fleet.groups.flatMap((g) => g.subgroups.flatMap((b) => b.roots))) : null;
}

export function FleetView() {
  const [look, setLook] = useState<Look>(() => stored("argus.fleet.look", ["canvas", "board"], "canvas"));
  const [grouping, setGrouping] = useState<FleetGrouping>(() => stored("argus.fleet.group", ["repo", "task"], "repo"));

  const { list, now, fleet } = useFleet(grouping);
  const peek = useApp((s) => s.peek);
  const own = useApp((s) => s.session?.id);
  const at = useApp((s) => s.look);
  const alone = useApp((s) => s.repo);
  const groups = useMemo(() => repoGroups(fleet), [fleet]);
  const paths = useMemo(() => addresses(groups), [groups]);
  // what the navigator goes to is drawn by repository, on the canvas
  const going = useApp((s) => s.going.length > 0);
  useEffect(() => {
    if (!going) return;
    setLook("canvas");
    setGrouping("repo");
  }, [going]);
  const histories = useHistories(groups, now);
  const repo = look === "canvas" && grouping === "repo" && alone ? groups.find((g) => g.key === alone) : undefined;
  const tickets = useTickets(repo?.path, now);
  // the header counts what the canvas shows
  const seen = repo
    ? {
        total: repo.sessions.length,
        input: repo.sessions.filter((f) => f.attention === "input").length,
        active: repo.sessions.filter((f) => f.attention === "active").length,
      }
    : fleet;
  const looked = useMemo(() => find(fleet, peek), [fleet, peek]);
  // sessions that finished in the background keep their agents running until they are ended
  const idle = (list ?? []).filter((s) => s.open && s.status === "idle" && s.id !== own);
  const endIdle = async () => {
    const done = await Promise.allSettled(idle.map((s) => api.close(s.id)));
    const failed = done.filter((r) => r.status === "rejected").length;
    if (failed) set({ notice: `Could not end ${failed} of ${idle.length} sessions.` });
  };
  const pick = <T extends string>(key: string, value: T, apply: (v: T) => void) => {
    apply(value);
    remember(key, value);
  };

  return (
    <>
      <section
        id="fleet"
        data-look={look}
        data-peek={looked || at ? "" : undefined}
        aria-label="Fleet: every session at once"
      >
        <div className="board-top">
          <div className="fleet-lead">
            <button className="chipbtn home-btn" type="button" onClick={() => setView("board")}>
              <span aria-hidden="true">←</span> Board
            </button>
            {repo && (
              <nav className="fleet-crumbs" aria-label="Where you are">
                <button className="linkbtn" type="button" onClick={() => openRepo(null)}>
                  All repositories
                </button>
                <span aria-hidden="true">/</span>
                <strong>{repo.name}</strong>
              </nav>
            )}
            {tickets?.note && <span className="tickets-note">{tickets.note}</span>}
            <p className="board-summary" aria-live="polite">
              <strong>{seen.total === 1 ? "1 session" : `${seen.total} sessions`}</strong>
              {seen.input > 0 && <span className="board-count waiting">{seen.input} waiting</span>}
              {seen.active > 0 && <span className="board-count">{seen.active} working</span>}
              {seen.total > 0 && !seen.input && !seen.active && <span className="board-count">all quiet</span>}
            </p>
          </div>
          <div className="glance-actions">
            {idle.length > 0 && (
              <button
                className="chipbtn"
                type="button"
                onClick={() => void endIdle()}
                title="Ends the agents of sessions that finished in the background. They stay in your list and can be picked up again."
              >
                {`End ${idle.length} idle`}
              </button>
            )}
            {(fleet.tasks || grouping === "task") && (
              // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring form semantics to a toolbar
              <div className="viewtoggle" role="group" aria-label="Group by">
                <button
                  className="chipbtn"
                  type="button"
                  aria-pressed={grouping === "repo"}
                  onClick={() => pick("argus.fleet.group", "repo", setGrouping)}
                  title="Group sessions by repository, then branch"
                >
                  By repo
                </button>
                <button
                  className="chipbtn"
                  type="button"
                  aria-pressed={grouping === "task"}
                  onClick={() => pick("argus.fleet.group", "task", setGrouping)}
                  title="Group sessions by the task they name (ARGUS_TASK)"
                >
                  By task
                </button>
              </div>
            )}
            {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would bring form semantics to a toolbar */}
            <div className="viewtoggle" role="group" aria-label="View">
              <button
                className="chipbtn"
                type="button"
                aria-pressed={look === "canvas"}
                onClick={() => pick("argus.fleet.look", "canvas", setLook)}
                title="Every session on one canvas"
              >
                Canvas
              </button>
              <button
                className="chipbtn"
                type="button"
                aria-pressed={look === "board"}
                onClick={() => pick("argus.fleet.look", "board", setLook)}
                title="The same groups as lists"
              >
                List
              </button>
            </div>
            <ThemeButton />
          </div>
        </div>

        {list === null ? (
          <p className="fleet-note">Loading…</p>
        ) : fleet.total === 0 ? (
          <div className="fleet-empty">
            <h2>No sessions running</h2>
            <p>
              Sessions you start in Argus appear here. To see sessions started elsewhere as well, add Argus's hooks once
              for each agent you use (claude, codex, cursor or antigravity):
            </p>
            <pre>npm run hooks -- install claude</pre>
            <p>Sessions that ended more than 12 hours ago are in Sessions, in the chat panel.</p>
          </div>
        ) : look === "canvas" && grouping === "repo" ? (
          <RepoCanvas
            groups={repo ? [repo] : groups}
            histories={histories}
            at={paths}
            alone={!!repo}
            tickets={tickets}
            now={now}
          />
        ) : look === "canvas" ? (
          <FleetCanvas fleet={fleet} now={now} />
        ) : (
          fleet.groups.map((g) => (
            <section className="fleet-repo" key={g.key} aria-label={g.name}>
              <header className="fleet-repo-head">
                <h2>{g.name}</h2>
                {g.detail && <span className="fleet-path">{g.detail}</span>}
              </header>
              {g.subgroups.map((b) => (
                <div className="fleet-branch" key={b.key}>
                  {(b.name || g.detail) && (
                    <h3>
                      <BranchGlyph />
                      {b.name || "no branch"}
                      <span className="fleet-n">{b.count}</span>
                    </h3>
                  )}
                  <div className="fleet-grid">
                    {b.roots.map((f) => (
                      <Tree key={f.session.id} f={f} now={now} within={b.name} />
                    ))}
                  </div>
                </div>
              ))}
            </section>
          ))
        )}
      </section>
      {at && <LookPanel at={at} groups={groups} histories={histories} tickets={tickets} now={now} />}
      {looked && <Peek f={looked.f} parent={looked.parent} now={now} />}
    </>
  );
}

/** A session and, indented under it, the sessions it started. */
function Tree({ f, now, within }: { f: FleetSession; now: number; within: string }) {
  return (
    <div className="fleet-tree">
      <Tile f={f} now={now} within={within} />
      {f.children.length > 0 && (
        <div className="fleet-children">
          {f.children.map((c) => (
            <Tree key={c.session.id} f={c} now={now} within={within} />
          ))}
        </div>
      )}
    </div>
  );
}
