// A session looked into from the fleet: what it was asked, what it is doing, its plan and its latest words, live,
// beside the fleet rather than in place of it. It folds the session's events into core's small digest, so looking in
// on one costs little however long it has run. Opening its canvas is one more click; so is ending one that sits idle.

import { digest, type FleetSession, freshDigest, isAsk, repoKey, type SessionSummary, statusLine } from "@argus/core";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ControlCard } from "../chat/ControlCard.tsx";
import { Markdown } from "../chat/markdown.tsx";
import { api } from "../engine/api.ts";
import { openAt } from "../engine/goto.ts";
import { talkTo } from "../engine/runs.ts";
import { lookInto, openRepo, set } from "../engine/store.ts";
import { openTile, startedBy } from "./Tile.tsx";
import { useEvents } from "./useFleet.ts";

const MARK = { running: "●", done: "✓", failed: "✕" } as const;

export function Peek({
  f,
  parent,
  now,
  queue,
}: {
  f: FleetSession;
  /** the session that started it, when that is on the fleet too */
  parent: SessionSummary | undefined;
  now: number;
  /** the way through the sessions that wait */
  queue: ReactNode;
}) {
  const s = f.session;
  const d = useEvents(s, freshDigest, digest);
  const [busy, setBusy] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another session starts at its top
  useEffect(() => {
    // in a block: newer browsers return a promise here, which is no cleanup
    body.current?.scrollTo(0, 0);
  }, [s.id]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && lookInto(null);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const act = async (what: () => Promise<unknown>, verb: string) => {
    setBusy(true);
    try {
      await what();
    } catch (err) {
      set({ notice: `Could not ${verb} that session: ${(err as Error).message}` });
    }
    setBusy(false);
  };
  const working = f.attention !== "idle";
  const planned = d?.plan.filter((p) => p.status === "completed").length ?? 0;
  const key = repoKey(s);
  const facts = [
    s.host && `on ${s.host}`,
    `${s.turns} turn${s.turns === 1 ? "" : "s"}`,
    s.costUsd > 0 && `$${s.costUsd.toFixed(2)}`,
  ].filter(Boolean);

  return (
    <aside className="fleet-peek" aria-label={`Session: ${s.title}`}>
      {queue}
      <header>
        <span className={`fleet-by${s.origin === "external" ? " external" : ""}`}>{startedBy(s)}</span>
        <button type="button" className="peek-close" aria-label="Close" onClick={() => lookInto(null)}>
          ×
        </button>
        <h2>{s.title}</h2>
        <p className={`fleet-status peek-status ${f.attention}`}>
          <span className="fleet-dot" aria-hidden="true" />
          {statusLine(f, now)}
        </p>
        <p className="peek-facts">
          {key && (
            <>
              <button type="button" className="linkbtn" onClick={() => openRepo(key)}>
                {s.repository || s.repo}
              </button>
              {" · "}
            </>
          )}
          {key && s.branch && (
            <>
              <button
                type="button"
                className="linkbtn"
                onClick={() => {
                  const { branch } = s;
                  if (branch) lookInto({ repo: key, branch });
                }}
              >
                {s.branch}
              </button>
              {" · "}
            </>
          )}
          {facts.join(" · ")}
        </p>
      </header>
      <div className="peek-body" ref={body}>
        {!d ? (
          <p className="muted">Loading…</p>
        ) : (
          <>
            {f.attention === "input" && (
              <section className="peek-waiting">
                {d.waiting.map((w) => (
                  <ControlCard
                    key={`${s.id} ${w.id} ${w.text}`}
                    control={w.control}
                    of={{ id: s.id, live: !!s.open || isAsk(w.id) }}
                  />
                ))}
                {s.origin === "external" && !d.waiting.some((w) => isAsk(w.id)) && (
                  <p className="muted">{`Answer it where the session runs${s.cwd ? `: ${s.cwd}` : "."}`}</p>
                )}
              </section>
            )}
            {d.asked && d.asked.replace(/\s+/g, " ").slice(0, 100) !== s.title.slice(0, 100) && (
              <section>
                <h3>Last asked</h3>
                <p className="peek-asked">{d.asked}</p>
              </section>
            )}
            {d.plan.length > 0 && (
              <section>
                <h3>
                  Plan <span className="fleet-n">{`${planned} of ${d.plan.length}`}</span>
                </h3>
                <ul className="peek-plan">
                  {d.plan.map((p) => (
                    <li key={p.text} className={p.status}>
                      {p.text}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {d.steps.length > 0 && (
              <section>
                <h3>
                  Steps <span className="fleet-n">{d.count}</span>
                </h3>
                <ol className="peek-steps">
                  {d.count > d.steps.length && <li className="muted">{`${d.count - d.steps.length} earlier`}</li>}
                  {d.steps.map((x) => {
                    // a session that went quiet or ended is not still running its last step
                    const status = x.status === "running" && !working ? "done" : x.status;
                    return (
                      <li key={x.id} className={status} aria-label={`${x.label}, ${status}`}>
                        <span aria-hidden="true">{MARK[status]}</span>
                        <button
                          type="button"
                          className="peek-step"
                          title="Go to this step on its canvas"
                          disabled={busy}
                          onClick={() => void act(() => openAt(s, { step: x.id }), "open")}
                        >
                          {x.label}
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </section>
            )}
            {d.said && (
              <section>
                <h3>{d.finished ? "Answer" : "Latest"}</h3>
                <Markdown text={d.said} className="peek-said" />
              </section>
            )}
            {!d.said && !d.steps.length && !d.plan.length && <p className="muted">Nothing reported yet.</p>}
            {(parent || f.children.length > 0) && (
              <section>
                <h3>Swarm</h3>
                <ul className="peek-links">
                  {parent && (
                    <li>
                      <span className="muted">Started by</span>
                      <button type="button" className="linkbtn" onClick={() => void openTile(parent)}>
                        {parent.title}
                      </button>
                    </li>
                  )}
                  {f.children.map((c) => (
                    <li key={c.session.id}>
                      <span className="muted">Started</span>
                      <button type="button" className="linkbtn" onClick={() => void openTile(c.session)}>
                        {c.session.title}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
      <footer>
        <button
          type="button"
          className={f.attention === "input" ? "chipbtn" : "chipbtn primary"}
          disabled={busy}
          onClick={() => void act(() => openTile(s), "open")}
        >
          Open canvas
        </button>
        {s.origin !== "external" && (s.open || s.resumable) && (
          <button
            type="button"
            className="chipbtn"
            disabled={busy}
            title="Its chat, beside the fleet"
            onClick={() => void act(() => talkTo(s), "talk to")}
          >
            Talk to it
          </button>
        )}
        {s.open && working && (
          <button
            type="button"
            className="chipbtn"
            disabled={busy}
            onClick={() => void act(() => api.interrupt(s.id), "stop")}
          >
            Stop
          </button>
        )}
        {s.open && !working && (
          <button
            type="button"
            className="chipbtn"
            disabled={busy}
            title="Ends its agent. The session stays in your list and can be picked up again."
            onClick={() => void act(() => api.close(s.id), "end")}
          >
            End session
          </button>
        )}
      </footer>
    </aside>
  );
}
