// A commit, a branch or a ticket looked into from a repository's tree, beside it. A commit shows its message and its diff, and
// leads to the session that made it, at that commit; a branch leads to its commits and the sessions on it, and a
// ticket to its text as agents rewrite it (`DocPanel`), its agents and the tickets around it.

import {
  type FleetSession,
  type GitCommitDetail,
  type RepoGroup,
  type RepoHistory,
  statusLine,
  type Ticket,
  type TicketList,
  ticketsBySession,
  ticketsOn,
  timeAgo,
} from "@argus/core";
import { type ReactNode, useEffect, useState } from "react";
import { Markdown } from "../chat/markdown.tsx";
import { api } from "../engine/api.ts";
import { openAt } from "../engine/goto.ts";
import { type Look, lookInto, set } from "../engine/store.ts";
import { Diff } from "../inspector/Inspector.tsx";
import { DocBy, FilePanel, LiveDoc } from "./DocPanel.tsx";
import { openTile } from "./Tile.tsx";

interface Props {
  at: Look;
  groups: RepoGroup[];
  histories: ReadonlyMap<string, RepoHistory>;
  tickets: TicketList | undefined;
  now: number;
}

export function LookPanel({ at, groups, histories, tickets, now }: Props) {
  const group = groups.find((g) => g.key === at.repo);
  const history = histories.get(at.repo);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && lookInto(null);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  if (!group) return null;
  if ("file" in at) return <FilePanel key={at.file} path={at.file} group={group} now={now} />;
  if ("ticket" in at) {
    const t = tickets?.tickets.find((x) => x.id === at.ticket);
    return t && tickets ? <TicketPanel key={t.id} t={t} list={tickets} group={group} now={now} /> : null;
  }
  return "sha" in at ? (
    <CommitPanel key={at.sha} sha={at.sha} group={group} history={history} now={now} />
  ) : (
    <BranchPanel key={at.branch} branch={at.branch} group={group} history={history} now={now} />
  );
}

export function Panel({
  kind,
  title,
  facts,
  children,
  doc,
}: {
  kind: string;
  title: string;
  facts: ReactNode;
  children: ReactNode;
  /** it is something to read: wider, and it keeps its own scroll */
  doc?: boolean;
}) {
  return (
    <aside className={`fleet-peek${doc ? " doc" : ""}`} aria-label={`${kind}: ${title}`}>
      <header>
        <span className="fleet-by">{kind}</span>
        <button type="button" className="peek-close" aria-label="Close" onClick={() => lookInto(null)}>
          ×
        </button>
        <h2>{title}</h2>
        <p className="peek-facts">{facts}</p>
      </header>
      <div className="peek-body">{children}</div>
    </aside>
  );
}

function List({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      <ul className="peek-links">{children}</ul>
    </section>
  );
}

function CommitPanel({
  sha,
  group,
  history,
  now,
}: {
  sha: string;
  group: RepoGroup;
  history: RepoHistory | undefined;
  now: number;
}) {
  const [full, setFull] = useState<GitCommitDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const { path } = group;
  useEffect(() => {
    let current = true;
    if (path)
      void api
        .commit(path, sha)
        .catch(() => null)
        .then((c) => {
          if (!current) return;
          setFull(c);
          setFailed(!c);
        });
    return () => {
      current = false;
    };
  }, [path, sha]);
  const c = full ?? history?.commits.find((x) => x.sha === sha);
  if (!c) return null;
  const made = group.sessions.filter((f) => f.session.commits?.includes(c.subject));
  const next = history?.commits.filter((x) => x.parents.includes(sha)) ?? [];
  const before = history?.commits.filter((x) => c.parents.includes(x.sha)) ?? [];
  const go = async (f: FleetSession) => {
    try {
      await openAt(f.session, { commit: c.subject });
    } catch (err) {
      set({ notice: `Could not open that session: ${(err as Error).message}` });
    }
  };
  const link = (label: string, list: typeof next) =>
    list.map((x) => (
      <li key={x.sha}>
        <span className="muted">{label}</span>
        <button type="button" className="linkbtn" onClick={() => lookInto({ repo: group.key, sha: x.sha })}>
          {x.subject}
        </button>
      </li>
    ));

  return (
    <Panel kind={`Commit ${sha.slice(0, 7)}`} title={c.subject} facts={`${c.author} · ${timeAgo(c.t, now)}`}>
      {made.length > 0 && (
        <List title="Made by">
          {made.map((f) => (
            <li key={f.session.id}>
              <button type="button" className="linkbtn" onClick={() => void go(f)}>
                {f.session.title}
              </button>
            </li>
          ))}
        </List>
      )}
      {full?.body && <p className="peek-asked">{full.body}</p>}
      {full ? (
        <section>
          <h3>
            Files <span className="fleet-n">{full.files.length + (full.moreFiles ?? 0)}</span>
          </h3>
          {full.files.map((f) => (
            <details key={f.file} className="peek-file">
              <summary>
                <span>{f.file}</span>
                <span className="add">+{f.added}</span>
                <span className="del">−{f.removed}</span>
              </summary>
              {f.lines.length ? <Diff lines={f.lines} /> : <p className="muted">No lines to show.</p>}
              {f.more && <p className="muted">{`${f.more} more lines`}</p>}
            </details>
          ))}
          {full.moreFiles && <p className="muted">{`and ${full.moreFiles} more files`}</p>}
        </section>
      ) : (
        <p className="muted">{failed ? "Git could not show this commit." : "Loading…"}</p>
      )}
      {(before.length > 0 || next.length > 0) && (
        <List title="History">
          {link("Before", before)}
          {link("After", next)}
        </List>
      )}
    </Panel>
  );
}

function BranchPanel({
  branch,
  group,
  history,
  now,
}: {
  branch: string;
  group: RepoGroup;
  history: RepoHistory | undefined;
  now: number;
}) {
  const sessions = group.sessions.filter((f) => f.session.branch === branch);
  const bySha = new Map(history?.commits.map((c) => [c.sha, c]));
  const chain = (sha: string | undefined, stop: ReadonlySet<string>) => {
    const out = [];
    for (let c = bySha.get(sha ?? ""); c && !stop.has(c.sha); c = bySha.get(c.parents[0] ?? "")) out.push(c);
    return out;
  };
  const trunk = chain(history?.tip, new Set());
  const isTrunk = history?.trunk === branch;
  const known = history?.branches.find((b) => b.name === branch)?.sha;
  // a merged branch whose name is gone is found by the merge that brought it in
  const merge = trunk.find((c) => c.parents[1] && (c.parents[1] === known || (!known && c.subject.includes(branch))));
  const commits = isTrunk ? trunk : chain(known ?? merge?.parents[1], new Set(trunk.map((c) => c.sha)));
  const state = isTrunk
    ? "The branch the others come from"
    : merge
      ? `Merged ${timeAgo(merge.t, now)}`
      : history
        ? `Not merged into ${history.trunk}`
        : "Its history is on another machine";
  return (
    <Panel kind="Branch" title={branch} facts={state}>
      {sessions.length > 0 && (
        <List title="Sessions on it">
          {sessions.map((f) => (
            <li key={f.session.id}>
              <button type="button" className="linkbtn" onClick={() => void openTile(f.session)}>
                {f.session.title}
              </button>
              <span className="muted">{statusLine(f, now)}</span>
            </li>
          ))}
        </List>
      )}
      {merge && (
        <List title="Merged by">
          <li>
            <button type="button" className="linkbtn" onClick={() => lookInto({ repo: group.key, sha: merge.sha })}>
              {merge.subject}
            </button>
          </li>
        </List>
      )}
      {commits.length > 0 && (
        <List title="Commits">
          {commits.map((c) => (
            <li key={c.sha}>
              <button type="button" className="linkbtn" onClick={() => lookInto({ repo: group.key, sha: c.sha })}>
                {c.subject}
              </button>
              <span className="muted">{timeAgo(c.t, now)}</span>
            </li>
          ))}
        </List>
      )}
      {!sessions.length && !commits.length && <p className="muted">It has no commits of its own yet.</p>}
    </Panel>
  );
}

function TicketPanel({ t, list, group, now }: { t: Ticket; list: TicketList; group: RepoGroup; now: number }) {
  const on = ticketsBySession(list, group.sessions);
  const agents = group.sessions.filter((f) => on.get(f.session.id) === t.id);
  const touched = ticketsOn(group.sessions, now).get(t.id);
  const near = (title: string, tickets: Ticket[]) =>
    tickets.length > 0 && (
      <List title={title}>
        {tickets.map((x) => (
          <li key={x.id}>
            <span className="muted">{x.id}</span>
            <button type="button" className="linkbtn" onClick={() => lookInto({ repo: group.key, ticket: x.id })}>
              {x.title}
            </button>
            <span className="muted">{x.state}</span>
          </li>
        ))}
      </List>
    );
  return (
    <Panel
      doc
      kind={`Ticket ${t.id}`}
      title={t.title}
      facts={
        <>
          {[t.state, t.assignee].filter(Boolean).join(", ")}
          {touched && <DocBy d={touched} now={now} />}
        </>
      }
    >
      {touched ? (
        <LiveDoc key={touched.f.session.id} d={touched} text={t.description} />
      ) : (
        t.description && <Markdown text={t.description} className="reader" />
      )}
      {agents.length > 0 ? (
        <List title="Agents on it">
          {agents.map((f) => (
            <li key={f.session.id}>
              <button type="button" className="linkbtn" onClick={() => void openTile(f.session)}>
                {f.session.title}
              </button>
              <span className="muted">{statusLine(f, now)}</span>
            </li>
          ))}
        </List>
      ) : (
        !touched && <p className="muted">No agent is on it.</p>
      )}
      {near(
        "Waits for",
        list.tickets.filter((x) => t.blockedBy.includes(x.id)),
      )}
      {near(
        "Blocks",
        list.tickets.filter((x) => x.blockedBy.includes(t.id)),
      )}
      {t.url && (
        <p>
          <a className="chipbtn" href={t.url} target="_blank" rel="noopener noreferrer">
            Open in {list.source || new URL(t.url).hostname}
          </a>
        </p>
      )}
    </Panel>
  );
}
