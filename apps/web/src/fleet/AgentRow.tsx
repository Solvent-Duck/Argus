// One agent in a repository, as a row: who it is and what it is doing, then what it read, each commit, what it has done
// since, its pull request, and what it answered or why it failed. A box opens where it is; what is inside opens on the agent's own canvas.

import { type AgentRow, ROW, type RowBox, type SessionSummary, statusLine, timeAgo } from "@argus/core";
import { Glyph } from "../canvas/glyphs.tsx";
import { Markdown } from "../chat/markdown.tsx";
import { openAt } from "../engine/goto.ts";
import { lookInto, set, useApp } from "../engine/store.ts";
import { BranchGlyph, enterSession, startedBy } from "./Tile.tsx";

const GLYPHS = { source: "source", search: "query", step: "transform" } as const;

async function openStep(s: SessionSummary, step: string): Promise<void> {
  try {
    await openAt(s, { step });
  } catch (err) {
    set({ notice: `Could not open that session: ${(err as Error).message}` });
  }
}

interface Props {
  row: AgentRow;
  repo: string;
  now: number;
  onToggle: (key: string) => void;
}

export function AgentRowView({ row, repo, now, onToggle }: Props) {
  const s = row.f.session;
  const peeked = useApp((x) => x.peek === s.id);
  const { branch } = s;
  const { ticket } = row;
  const last = row.boxes.at(-1);
  const who = [startedBy(s), s.host].filter(Boolean).join(" · ");
  return (
    <section
      className={`row ${row.f.attention}`}
      data-into="near"
      aria-label={s.title}
      style={{ transform: `translate(${row.x}px, ${row.y}px)`, width: row.w, height: row.h }}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("button, a")) void enterSession(s, e.currentTarget);
      }}
    >
      <button
        type="button"
        className="row-head"
        data-at={`agent/${s.id}`}
        aria-pressed={peeked}
        title={s.title}
        onClick={(e) => void enterSession(s, e.currentTarget)}
      >
        <span className="fleet-title">{s.title}</span>
        <span className="fleet-status">
          <span className="fleet-dot" aria-hidden="true" />
          <b>{statusLine(row.f, now)}</b>
          <span className="who">{who}</span>
        </span>
      </button>
      <span className="row-where">
        {ticket && (
          <button type="button" title="Its ticket" onClick={() => lookInto({ repo, ticket })}>
            {ticket}
          </button>
        )}
        {branch && (
          <button type="button" className="row-branch" title={branch} onClick={() => lookInto({ repo, branch })}>
            <BranchGlyph />
            <span>{branch}</span>
          </button>
        )}
      </span>
      {last && last.x > 0 && (
        <i className="row-line" style={{ top: last.y + ROW.h / 2, width: last.x }} aria-hidden="true" />
      )}
      {row.loading && <p className="row-note">Reading what it did…</p>}
      {!row.loading && !row.boxes.length && <p className="row-note">Nothing read or changed yet</p>}
      {row.boxes.map((b) => (
        <Box key={b.id} b={b} s={s} repo={repo} now={now} onToggle={onToggle} />
      ))}
    </section>
  );
}

function Box({
  b,
  s,
  repo,
  now,
  onToggle,
}: {
  b: RowBox;
  s: SessionSummary;
  repo: string;
  now: number;
  onToggle: (key: string) => void;
}) {
  const { commit, toggle } = b;
  const place = { left: b.x, top: b.y, width: b.w, height: ROW.h };
  const inside = (
    <>
      <b>
        {toggle && <span aria-hidden="true">{b.open ? "▾ " : "▸ "}</span>}
        {b.label}
      </b>
      {b.detail && <span>{b.detail}</span>}
    </>
  );
  const note = [commit?.sha.slice(0, 7), b.t && timeAgo(b.t, now)].filter(Boolean).join(", ");
  return (
    <>
      {b.kind === "commit" &&
        (commit ? (
          <button
            type="button"
            className="row-over"
            style={{ left: b.x, top: b.y - ROW.note }}
            title="Its message and diff"
            onClick={() => lookInto({ repo, sha: commit.sha })}
          >
            {note}
          </button>
        ) : (
          <span className="row-over" style={{ left: b.x, top: b.y - ROW.note }}>
            {note}
          </span>
        ))}
      {b.kind === "pr" && b.url ? (
        <a className="row-box pr" style={place} href={b.url} target="_blank" rel="noopener noreferrer">
          {inside}
        </a>
      ) : (
        <button
          type="button"
          className={`row-box ${b.kind}`}
          style={place}
          title={b.label}
          {...(toggle ? { "aria-expanded": !!b.open } : {})}
          onClick={() => {
            if (toggle) onToggle(toggle);
            else if (commit) lookInto({ repo, sha: commit.sha });
            else if (b.step) void openStep(s, b.step);
          }}
        >
          {inside}
        </button>
      )}
      {b.text && (
        // the canvas keeps the wheel but where there is more to scroll to
        <div
          className={`row-text${b.text.scrolls ? " noscroll" : ""}`}
          style={{ left: b.text.x, top: b.text.y, width: b.text.w, ...(b.text.scrolls ? { height: b.text.h } : {}) }}
        >
          <Markdown text={b.text.body} />
        </div>
      )}
      {b.items.map((i) => (
        <button
          key={i.id}
          type="button"
          className={`row-item ${i.status}`}
          style={{ left: i.x, top: i.y, width: i.w }}
          title={i.label}
          onClick={() => void openStep(s, i.id)}
        >
          <Glyph name={GLYPHS[i.kind]} />
          <span>{i.label}</span>
          {i.status === "failed" && <em>failed</em>}
        </button>
      ))}
    </>
  );
}
