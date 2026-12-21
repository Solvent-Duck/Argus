// The Fleet: every session at once, whoever started it (Argus, or an agent in a terminal reporting through its
// hooks), grouped by repository and then branch. One tile per session, the ones that need someone first. It is
// drawn from the bridge's session summaries, so it costs the same whether a session has ten events or ten thousand;
// a session's events load when its tile is opened.

import { buildFleet, type FleetSession, type SessionSummary } from "@argus/core";
import { useEffect, useMemo, useState } from "react";
import { ThemeButton } from "../canvas/CanvasControls.tsx";
import { api } from "../engine/api.ts";
import { openFleetSession } from "../engine/runs.ts";
import { set, setView, useApp } from "../engine/store.ts";

const PROVIDER: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  antigravity: "Antigravity",
};

/** Who runs the session: the provider's product for a watched one, Argus for one started here. */
const startedBy = (s: SessionSummary) =>
  s.origin === "external" ? (PROVIDER[s.provider ?? ""] ?? s.provider ?? "External") : "Argus";

function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** What the session is doing, in a line. */
function statusLine(f: FleetSession, now: number): string {
  const s = f.session;
  if (f.attention === "input") return "Waiting for someone";
  if (f.attention === "active") return s.verb || "Working";
  if (s.status === "running") return `Quiet since ${ago(s.updated, now)}`;
  return `${s.status === "closed" || !s.status ? "Ended" : "Finished its turn"} ${ago(s.updated, now)}`;
}

export function FleetView() {
  const rev = useApp((s) => s.fleetRev);
  const [list, setList] = useState<SessionSummary[] | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // biome-ignore lint/correctness/useExhaustiveDependencies: read the list again whenever the bridge says it changed
  useEffect(() => {
    let current = true;
    void api.sessions().then((l) => {
      if (!current) return;
      setList(l);
      setNow(Date.now());
    });
    return () => {
      current = false;
    };
  }, [rev]);

  // "5m ago" and a session going quiet change with the clock, not with an event
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(t);
  }, []);

  const fleet = useMemo(() => buildFleet(list ?? [], now), [list, now]);

  return (
    <section id="fleet" aria-label="Fleet: every session at once">
      <div className="board-top">
        <div className="fleet-lead">
          <button className="chipbtn home-btn" type="button" onClick={() => setView("board")}>
            <span aria-hidden="true">←</span> Board
          </button>
          <p className="board-summary" aria-live="polite">
            <strong>{fleet.total === 1 ? "1 session" : `${fleet.total} sessions`}</strong>
            {fleet.input > 0 && <span className="board-count waiting">{fleet.input} waiting</span>}
            {fleet.active > 0 && <span className="board-count">{fleet.active} working</span>}
            {fleet.total > 0 && !fleet.input && !fleet.active && <span className="board-count">all quiet</span>}
          </p>
        </div>
        <div className="glance-actions">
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
      ) : (
        fleet.repos.map((r) => (
          <section className="fleet-repo" key={r.repo} aria-label={r.name}>
            <header className="fleet-repo-head">
              <h2>{r.name}</h2>
              {r.repo && <span className="fleet-path">{r.repo}</span>}
            </header>
            {r.branches.map((b) => (
              <div className="fleet-branch" key={b.branch}>
                {r.repo && (
                  <h3>
                    <BranchGlyph />
                    {b.branch || "no branch"}
                    <span className="fleet-n">{b.sessions.length}</span>
                  </h3>
                )}
                <div className="fleet-grid">
                  {b.sessions.map((f) => (
                    <Tile key={f.session.id} f={f} now={now} />
                  ))}
                </div>
              </div>
            ))}
          </section>
        ))
      )}
    </section>
  );
}

function Tile({ f, now }: { f: FleetSession; now: number }) {
  const s = f.session;
  const [opening, setOpening] = useState(false);
  const open = async () => {
    setOpening(true);
    try {
      await openFleetSession(s);
    } catch (err) {
      set({ notice: `Could not open that session: ${(err as Error).message}` });
      setOpening(false);
    }
  };
  return (
    <button type="button" className={`fleet-tile ${f.attention}`} data-session={s.id} disabled={opening} onClick={open}>
      <span className="fleet-tile-top">
        <span className={`fleet-by${s.origin === "external" ? " external" : ""}`}>{startedBy(s)}</span>
        {s.task && <span className="fleet-task">{s.task}</span>}
      </span>
      <span className="fleet-title">{s.title}</span>
      <span className="fleet-status">
        <span className="fleet-dot" aria-hidden="true" />
        {statusLine(f, now)}
      </span>
      <span className="fleet-facts">
        {[`${s.turns} turn${s.turns === 1 ? "" : "s"}`, s.agents.length > 1 ? `${s.agents.length} agents` : ""]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </button>
  );
}

const BranchGlyph = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    aria-hidden="true"
  >
    <circle cx="4" cy="3.5" r="1.8" />
    <circle cx="4" cy="12.5" r="1.8" />
    <circle cx="12" cy="5.5" r="1.8" />
    <path d="M4 5.3v5.4M12 7.3c0 2.6-3 2.2-6.2 3.4" />
  </svg>
);
