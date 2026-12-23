// A session looked into from the fleet: what it was asked, what it is doing, its plan and its latest words, live,
// beside the fleet rather than in place of it. It folds the session's events into core's small digest, so looking in
// on one costs little however long it has run. Opening its canvas is one more click; so is ending one that sits idle.

import {
  digest,
  type FleetSession,
  freshDigest,
  parseJsonl,
  repoKey,
  type SessionDigest,
  type SessionSummary,
  statusLine,
  upgradeEvent,
} from "@argus/core";
import { useEffect, useRef, useState } from "react";
import { Markdown } from "../chat/markdown.tsx";
import { api } from "../engine/api.ts";
import { openAt } from "../engine/goto.ts";
import { talkTo } from "../engine/runs.ts";
import { lookInto, openRepo, set } from "../engine/store.ts";
import { openTile, startedBy } from "./Tile.tsx";

/** Follows a session's events into a digest: live where the bridge has it, from its recording where it is over. */
function useDigest(s: SessionSummary): SessionDigest | null {
  const [shown, setShown] = useState<SessionDigest | null>(null);
  const live = s.open || s.origin === "external";
  useEffect(() => {
    setShown(null);
    const d = freshDigest();
    let frame = 0;
    let gone = false;
    // many events arrive at once when a session opens: draw once for all of them
    const draw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => !gone && setShown({ ...d }));
    };
    const recording = async () => {
      const r = await fetch(`/api/recordings/${encodeURIComponent(s.id)}.jsonl`).catch(() => null);
      if (gone) return;
      if (r?.ok) for (const e of parseJsonl(await r.text())) digest(d, e);
      draw();
    };
    let es: EventSource | null = null;
    if (live) {
      let heard = false;
      es = new EventSource(`/api/sessions/${encodeURIComponent(s.id)}/events`);
      es.onmessage = (m) => {
        heard = true;
        try {
          const e = upgradeEvent(JSON.parse(m.data));
          if (!e) return;
          digest(d, e);
        } catch {
          return; // not an event
        }
        draw();
      };
      // the bridge no longer follows it: what it recorded is all there is
      es.onerror = () => {
        if (heard) return;
        es?.close();
        void recording();
      };
    } else void recording();
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      es?.close();
    };
  }, [s.id, live]);
  return shown;
}

const MARK = { running: "●", done: "✓", failed: "✕" } as const;

export function Peek({
  f,
  parent,
  now,
}: {
  f: FleetSession;
  /** the session that started it, when that is on the fleet too */
  parent: SessionSummary | undefined;
  now: number;
}) {
  const s = f.session;
  const d = useDigest(s);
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
                {d.waiting.length ? (
                  d.waiting.map((w) => <p key={w.id}>{w.text}</p>)
                ) : (
                  <p>It is waiting for an answer.</p>
                )}
                <p className="muted">
                  {s.origin === "external"
                    ? "Answer it where the session runs."
                    : "Talk to it, or open the session, to answer."}
                </p>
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
                      <button type="button" className="linkbtn" onClick={() => lookInto({ session: parent.id })}>
                        {parent.title}
                      </button>
                    </li>
                  )}
                  {f.children.map((c) => (
                    <li key={c.session.id}>
                      <span className="muted">Started</span>
                      <button type="button" className="linkbtn" onClick={() => lookInto({ session: c.session.id })}>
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
          className="chipbtn primary"
          disabled={busy}
          onClick={() => void act(() => openTile(s), "open")}
        >
          {f.attention === "input" && s.origin !== "external" ? "Open to answer" : "Open canvas"}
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
