// Every repository on one canvas, each as its git tree in a thin outline, or one of them on its own with more of its
// history, its files and its tickets. The layout is core's (`repoTree`). A click goes one level in: from all of them to
// one, from its tree to the agents on it or on the branch you clicked. A session goes to its own canvas; a commit, a
// file or a branch nobody is on, which have none, are looked into beside this one; and what is folded opens in place.

import {
  type Addresses,
  type CrewKind,
  crewOf,
  docName,
  FILE,
  type FleetSession,
  type Place,
  type RepoGroup,
  type RepoHistory,
  repoScene,
  repoTree,
  statusLine,
  type TicketList,
  type TreeFile,
  type TreeHead,
  ticketFlow,
  timeAgo,
} from "@argus/core";
import { useEffect, useMemo, useState } from "react";
import { Glyph } from "../canvas/glyphs.tsx";
import { ALL_AGENTS, type Look, lookInto, openRepo, set, toggleOpen, useApp } from "../engine/store.ts";
import { docStatus } from "./DocPanel.tsx";
import { crewLabel, Logo, SessionLogos } from "./Logo.tsx";
import { Stage, zoomInto } from "./Stage.tsx";
import { TicketFlowView } from "./Tickets.tsx";
import { BranchGlyph, enterSession, startedBy } from "./Tile.tsx";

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
  const open = useApp((s) => s.unfolded);
  const at = useApp((s) => s.look);
  const going = useApp((s) => s.going);
  const lit = useApp((s) => s.lit);
  // what is looked into or gone to is drawn, whatever is folded around it
  const peek = useApp((s) => s.peek);
  const show = useMemo(() => {
    const places = [at ?? {}, ...[...going, ...lit].map((path) => paths.read(path) ?? {})] as Place[];
    return [peek ?? "", ...places.flatMap((p) => [p.sha ?? "", p.branch ?? "", p.session ?? "", p.file ?? ""])].filter(
      Boolean,
    );
  }, [at, peek, going, lit, paths]);
  /** the kinds of agent in each repository */
  const crews = useMemo(() => new Map(groups.map((g) => [g.key, crewOf(g.sessions)])), [groups]);
  const scene = useMemo(
    () =>
      repoScene(
        groups.map((g) => repoTree(g, histories.get(g.key) ?? null, { now, open, alone, show })),
        aspect,
      ),
    [groups, histories, now, open, alone, show, aspect],
  );
  // on its own, its tickets below the tree
  const [only] = alone ? groups : [];
  const [tree] = scene.repos;
  const flow = useMemo(
    () =>
      only && tree && tickets?.tickets.length
        ? { ...ticketFlow(tickets, only.sessions, { open, key: only.key, now }), x: 0, y: tree.h + 32 }
        : undefined,
    [only, tree, tickets, open, now],
  );
  const bounds = flow ? { ...scene.bounds, x1: Math.max(scene.bounds.x1, flow.w), y1: flow.y + flow.h } : scene.bounds;

  // a ticket that is gone to may be among the folded ones
  useEffect(() => {
    const keys = going.flatMap((path) => {
      const p = paths.read(path);
      return p?.ticket && flow?.more && !flow.cards.some((c) => c.ticket.id === p.ticket) ? [flow.toggle] : [];
    });
    if (keys.some((k) => !open.has(k))) set({ unfolded: new Set([...open, ...keys]) });
  }, [going, paths, flow, open]);

  /** One level in, from what was clicked: a repository from among the others, or the agents of one. */
  const into = async (el: Element | null, repo: string, agents: string | null = null) => {
    if (el) await zoomInto(el);
    openRepo(repo, agents);
  };
  /** Beside its own repository, not among all of them. */
  const lookAt = async (el: Element, what: Look) => {
    if (!alone) await into(el.closest(".repo"), what.repo);
    lookInto(what);
  };

  return (
    <Stage
      of={alone ? `tree ${groups[0]?.key}` : "repositories"}
      bounds={bounds}
      focus={scene.focus}
      count={scene.repos.length + (flow ? 1 : 0)}
      minK={alone ? 0.7 : 0.01}
      maxK={alone ? 1.3 : 1.05}
      onAspect={setAspect}
      {...(alone ? { onLeave: () => openRepo(null) } : {})}
    >
      {scene.repos.map((r) => (
        <section
          key={r.key}
          className={`repo${r.dense ? " dense" : ""} enter${alone ? " alone" : ""}${alone && r.step < TITLED ? " close" : ""}`}
          data-at={paths.write({ repo: r.key })}
          data-repo={r.key}
          data-into={alone ? "near" : "fills"}
          aria-label={r.name}
          style={{ transform: `translate(${r.x}px, ${r.y}px)`, width: r.w, height: r.h }}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("button, a")) return;
            void into(e.currentTarget, r.key, alone ? ALL_AGENTS : null);
          }}
        >
          <h2>
            {alone ? (
              r.name
            ) : (
              <button
                type="button"
                className="repo-name"
                title={`Go into ${r.name}`}
                onClick={(e) => void into(e.currentTarget.closest(".repo"), r.key)}
              >
                {r.name}
              </button>
            )}
            {r.detail !== r.name && <span className="fleet-path">{r.detail}</span>}
            <Crew kinds={crews.get(r.key) ?? []} onMany={(el) => void into(el.closest(".repo"), r.key, ALL_AGENTS)} />
            {only && (
              <button
                type="button"
                className="repo-agents"
                title="What each has read, committed and done since"
                onClick={(e) => void into(e.currentTarget.closest(".repo"), r.key, ALL_AGENTS)}
              >
                {crew(only)}
              </button>
            )}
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
                onClick={(e) => {
                  if (commit) void lookAt(e.currentTarget, { repo: r.key, sha: commit.sha });
                  else if (key) toggleOpen(key);
                }}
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
              onClick={(e) => void lookAt(e.currentTarget, { repo: r.key, branch: n.branch })}
            >
              {n.branch}
            </button>
          ))}
          {r.heads.map((h) => (
            <Head
              key={h.line}
              h={h}
              repo={r.key}
              at={paths}
              now={now}
              onMore={(el) => (alone ? void into(el, r.key, h.branch || ALL_AGENTS) : toggleOpen(h.toggle))}
              onBranch={(el) =>
                h.sessions.length
                  ? void into(el, r.key, h.branch || ALL_AGENTS)
                  : void lookAt(el, { repo: r.key, branch: h.branch })
              }
            />
          ))}
          {r.files.map((d) => (
            <FileNode
              key={d.path}
              d={d}
              repo={r.key}
              at={paths.write({ repo: r.key, file: d.path })}
              now={now}
              onLook={lookAt}
            />
          ))}
          {r.moreFiles.n > 0 && (
            <button
              type="button"
              className="repo-more files"
              style={{ top: r.moreFiles.y }}
              aria-expanded={false}
              onClick={() => toggleOpen(r.moreFiles.toggle)}
            >
              {`${r.moreFiles.n} more ${r.moreFiles.n === 1 ? "file" : "files"}`}
            </button>
          )}
          {r.hidden > 0 && (
            <button
              type="button"
              className="repo-more branches"
              style={{ top: r.moreAt }}
              aria-expanded={false}
              onClick={() => toggleOpen(r.toggle)}
            >
              {r.rest}
            </button>
          )}
        </section>
      ))}
      {tickets && flow && (
        <TicketFlowView flow={flow} list={tickets} repo={only?.key ?? ""} at={paths} now={now} onToggle={toggleOpen} />
      )}
    </Stage>
  );
}

/** Commits closer together than this have no room for a title you can read: they say it when pointed at. */
const TITLED = 116;

/** A file agents read or wrote, in the repository but on no branch. It opens beside the canvas, as it is being written. */
function FileNode({
  d,
  repo,
  at,
  now,
  onLook,
}: {
  d: TreeFile;
  repo: string;
  at: string;
  now: number;
  onLook: (el: Element, what: Look) => Promise<void>;
}) {
  const looked = useApp((s) => !!s.look && "file" in s.look && s.look.repo === repo && s.look.file === d.path);
  return (
    <button
      type="button"
      className={`repo-file${d.now ? " active" : ""}`}
      data-at={at}
      style={{ left: d.x, top: d.y, width: FILE.w, height: FILE.h }}
      aria-pressed={looked}
      title={d.path}
      onClick={(e) => void onLook(e.currentTarget, { repo, file: d.path })}
    >
      <Glyph name="source" />
      <b>{docName(d.mark)}</b>
      <span>{docStatus(d, now)}</span>
    </button>
  );
}

/** What kinds of agent are in a repository: a logo each, faded where none of that kind is at work. */
function Crew({ kinds, onMany }: { kinds: CrewKind[]; onMany: (el: Element) => void }) {
  if (!kinds.length) return null;
  return (
    <span className="repo-crew">
      {kinds.map((k) => {
        const [one, ...more] = k.sessions;
        const label = crewLabel(k);
        return (
          <button
            key={k.provider}
            type="button"
            className={k.attention}
            data-provider={k.provider}
            title={label}
            aria-label={label}
            // the only one of its kind is gone to; of several, the repository's agents are
            onClick={(e) =>
              one && !more.length ? void enterSession(one.session, e.currentTarget) : onMany(e.currentTarget)
            }
          >
            <Logo of={k.provider} />
            {more.length > 0 && <span>{k.sessions.length}</span>}
          </button>
        );
      })}
    </span>
  );
}

/** Who is in a repository, in a few words. */
function crew({ sessions }: RepoGroup): string {
  const n = (what: FleetSession["attention"]) => sessions.filter((f) => f.attention === what).length;
  const [waiting, working] = [n("input"), n("active")];
  return [
    sessions.length === 1 ? "1 agent" : `${sessions.length} agents`,
    waiting && `${waiting} waiting`,
    working && `${working} working`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** The end of a branch: its name, and what each session on it is doing. */
function Head({
  h,
  repo,
  at,
  now,
  onMore,
  onBranch,
}: {
  h: TreeHead;
  repo: string;
  at: Addresses;
  now: number;
  onMore: (el: Element) => void;
  onBranch: (el: Element) => void;
}) {
  return (
    <div className="repo-head" data-branch={h.branch} style={{ left: h.x, top: h.y }}>
      <i className={`repo-end ${h.tone}`} aria-hidden="true" />
      <button
        type="button"
        {...(h.branch ? { "data-at": at.write({ repo, branch: h.branch }) } : {})}
        className="repo-branch"
        disabled={!h.branch && !h.sessions.length}
        title={h.sessions.length ? `The agents on ${h.branch || "no branch"}` : h.branch}
        onClick={(e) => onBranch(e.currentTarget.parentElement ?? e.currentTarget)}
      >
        <BranchGlyph />
        <span>{h.branch || "no branch"}</span>
        {!h.sessions.length && !!h.t && <span className="when">{timeAgo(h.t, now)}</span>}
      </button>
      {h.sessions.map((f) => (
        <Row key={f.session.id} f={f} now={now} />
      ))}
      {h.more > 0 && (
        <button
          type="button"
          className="repo-more"
          onClick={(e) => onMore(e.currentTarget.parentElement ?? e.currentTarget)}
        >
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
      onClick={(e) => void enterSession(s, e.currentTarget)}
    >
      <span className="fleet-title">
        <SessionLogos s={s} />
        {s.title}
      </span>
      <span className="fleet-status">
        <span className="fleet-dot" aria-hidden="true" />
        <b>{statusLine(f, now)}</b>
        <span className="who">{who}</span>
      </span>
    </button>
  );
}
