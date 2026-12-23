// Every repository on one canvas, each as its git tree in a thin outline, or one of them on its own with more of its
// history. The layout is core's (`repoTree`). Everything drawn leads somewhere: a repository's name opens it, a commit
// or a branch is looked into beside the canvas, a session too, and what is folded opens in place.

import {
  type Addresses,
  agentRows,
  agentsShown,
  type FleetSession,
  type RepoGroup,
  type RepoHistory,
  repoScene,
  repoTree,
  statusLine,
  type TicketList,
  type TreeHead,
  timeAgo,
} from "@argus/core";
import { useEffect, useMemo, useState } from "react";
import { lookInto, openRepo, set, useApp } from "../engine/store.ts";
import { AgentRowView } from "./AgentRow.tsx";
import { Stage } from "./Stage.tsx";
import { TicketFlowView } from "./Tickets.tsx";
import { BranchGlyph, startedBy } from "./Tile.tsx";
import { useTrails } from "./useFleet.ts";

export function RepoCanvas({
  groups,
  histories,
  at: paths,
  alone,
  tickets,
  now,
}: {
  groups: RepoGroup[];
  histories: ReadonlyMap<string, RepoHistory>;
  /** the address of everything drawn */
  at: Addresses;
  /** one repository, on its own */
  alone: boolean;
  /** its tickets, when it is on its own */
  tickets: TicketList | undefined;
  now: number;
}) {
  const [aspect, setAspect] = useState(1.6);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const at = useApp((s) => s.look);
  const toggle = (key: string) => {
    // folded by hand, so it is not to be unfolded again
    set({ going: [] });
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };
  const going = useApp((s) => s.going);
  const lit = useApp((s) => s.lit);
  // a commit that is looked into or gone to is drawn however old it is
  const show = useMemo(
    () =>
      [at && "sha" in at ? at.sha : "", ...[...going, ...lit].map((path) => paths.read(path)?.sha ?? "")].filter(
        Boolean,
      ),
    [at, going, lit, paths],
  );
  const scene = useMemo(
    () =>
      repoScene(
        groups.map((g) => repoTree(g, histories.get(g.key) ?? null, { now, open, alone, show })),
        aspect,
      ),
    [groups, histories, now, open, alone, show, aspect],
  );
  // on its own, what each agent in it did, below the tree
  const [only] = alone ? groups : [];
  const [tree] = scene.repos;
  const trails = useTrails(only ? agentsShown(only, open).map((f) => f.session) : [], now);
  const agents = useMemo(
    () =>
      only && tree
        ? agentRows(only, trails, histories.get(only.key) ?? null, { open, tree, aspect, tickets })
        : undefined,
    [only, tree, trails, histories, open, aspect, tickets],
  );

  // unfold whatever holds a place to go to; once open it is drawn, and there is nothing more to do
  useEffect(() => {
    const keys = going.flatMap((path) => {
      const p = paths.read(path);
      if (!p) return [];
      const f = groups.flatMap((g) => g.sessions).find((x) => x.session.id === p.session);
      const here = scene.repos.filter((r) =>
        f ? groups.find((g) => g.key === r.key)?.sessions.includes(f) : r.key === p.repo,
      );
      const folds = here.flatMap((r) => [
        ...r.heads
          .filter((h) => f && h.more && h.branch === (f.session.branch ?? "") && !h.sessions.includes(f))
          .map((h) => h.toggle),
        ...(p.branch && r.hidden && ![...r.heads, ...r.names].some((x) => x.branch === p.branch) ? [r.toggle] : []),
      ]);
      if (f && agents?.more && !agents.rows.some((r) => r.f === f)) folds.push(agents.toggle);
      const flow = agents?.tickets;
      if (p.ticket && flow?.more && !flow.cards.some((c) => c.ticket.id === p.ticket)) folds.push(flow.toggle);
      return folds;
    });
    setOpen((was) => (keys.every((k) => was.has(k)) ? was : new Set([...was, ...keys])));
  }, [going, paths, groups, scene, agents]);

  return (
    <Stage
      of={alone ? (groups[0]?.key ?? "") : "repositories"}
      bounds={agents?.bounds ?? scene.bounds}
      focus={scene.focus}
      count={agents ? agents.rows.length + (agents.tickets ? 1 : 0) : scene.repos.length}
      minK={alone ? 0.7 : 0.01}
      onAspect={setAspect}
    >
      {scene.repos.map((r) => (
        <section
          key={r.key}
          className="repo"
          data-at={paths.write({ repo: r.key })}
          aria-label={r.name}
          style={{ transform: `translate(${r.x}px, ${r.y}px)`, width: r.w, height: r.h }}
        >
          <h2>
            <button
              type="button"
              className="repo-name"
              disabled={alone}
              title={alone ? r.detail : `Open ${r.name}`}
              onClick={() => openRepo(r.key)}
            >
              {r.name}
            </button>
            {r.detail !== r.name && <span className="fleet-path">{r.detail}</span>}
          </h2>
          <svg className="repo-lines" aria-hidden="true">
            {r.lines.map((l) => (
              <g key={l.id} className={l.tone}>
                <path d={l.d} />
                {l.rest && <path d={l.rest} className="rest" />}
              </g>
            ))}
          </svg>
          {r.dots.map((d) => {
            const { commit, toggle: key } = d;
            return (
              <button
                key={d.id}
                type="button"
                {...(commit ? { "data-at": paths.write({ repo: r.key, sha: commit.sha }) } : {})}
                className={`repo-dot ${d.tone}${commit ? "" : " folded"}`}
                style={{ left: d.x, top: d.y }}
                title={d.label}
                {...(key ? { "aria-expanded": open.has(key) } : {})}
                aria-pressed={!!commit && !!at && "sha" in at && at.sha === commit.sha}
                onClick={() => (commit ? lookInto({ repo: r.key, sha: commit.sha }) : key && toggle(key))}
              >
                <span style={{ maxWidth: r.step - 14 }}>{d.label}</span>
              </button>
            );
          })}
          {r.names.map((n) => (
            <button
              key={n.line}
              type="button"
              data-at={paths.write({ repo: r.key, branch: n.branch })}
              className="repo-branch merged"
              style={{ left: n.x, top: n.y }}
              title={`${n.branch}, merged`}
              onClick={() => lookInto({ repo: r.key, branch: n.branch })}
            >
              {n.branch}
            </button>
          ))}
          {r.heads.map((h) => (
            <Head key={h.line} h={h} repo={r.key} at={paths} now={now} onMore={() => toggle(h.toggle)} />
          ))}
          {r.hidden > 0 && (
            <button type="button" className="repo-more" aria-expanded={false} onClick={() => toggle(r.toggle)}>
              {`${r.hidden} more ${r.hidden === 1 ? "branch" : "branches"} nobody is on`}
            </button>
          )}
        </section>
      ))}
      {agents?.rows.map((row) => (
        <AgentRowView key={row.f.session.id} row={row} repo={only?.key ?? ""} now={now} onToggle={toggle} />
      ))}
      {tickets && agents?.tickets && (
        <TicketFlowView
          flow={agents.tickets}
          list={tickets}
          repo={only?.key ?? ""}
          at={paths}
          now={now}
          onToggle={toggle}
        />
      )}
      {!!agents?.more && (
        <button
          type="button"
          className="row-more"
          style={{ left: agents.moreAt.x, top: agents.moreAt.y }}
          aria-expanded={false}
          onClick={() => toggle(agents.toggle)}
        >
          {`${agents.more} more ${agents.more === 1 ? "agent" : "agents"}`}
        </button>
      )}
    </Stage>
  );
}

/** The end of a branch: its name, and what each session on it is doing. */
function Head({
  h,
  repo,
  at,
  now,
  onMore,
}: {
  h: TreeHead;
  repo: string;
  at: Addresses;
  now: number;
  onMore: () => void;
}) {
  return (
    <div className="repo-head" style={{ left: h.x, top: h.y }}>
      <i className={`repo-end ${h.tone}`} aria-hidden="true" />
      <button
        type="button"
        {...(h.branch ? { "data-at": at.write({ repo, branch: h.branch }) } : {})}
        className="repo-branch"
        disabled={!h.branch}
        title={h.branch}
        onClick={() => lookInto({ repo, branch: h.branch })}
      >
        <BranchGlyph />
        <span>{h.branch || "no branch"}</span>
        {!h.sessions.length && !!h.t && <span className="when">{timeAgo(h.t, now)}</span>}
      </button>
      {h.sessions.map((f) => (
        <Row key={f.session.id} f={f} now={now} />
      ))}
      {h.more > 0 && (
        <button type="button" className="repo-more" aria-expanded={false} onClick={onMore}>
          {`${h.more} more ${h.more === 1 ? "session" : "sessions"}`}
        </button>
      )}
    </div>
  );
}

function Row({ f, now }: { f: FleetSession; now: number }) {
  const s = f.session;
  const peeked = useApp((x) => x.peek === s.id);
  const who = [startedBy(s), s.host, f.children.length ? `started ${f.children.length}` : ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      className={`repo-session ${f.attention}`}
      data-at={`agent/${s.id}`}
      aria-pressed={peeked}
      title={s.title}
      onClick={() => lookInto({ session: s.id })}
    >
      <span className="fleet-title">{s.title}</span>
      <span className="fleet-status">
        <span className="fleet-dot" aria-hidden="true" />
        <b>{statusLine(f, now)}</b>
        <span className="who">{who}</span>
      </span>
    </button>
  );
}
