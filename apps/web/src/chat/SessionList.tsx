// Past sessions: every recording the bridge has, newest first. Open one to look at it, resume it where it left off
// (the agents pick up their SDK sessions), fork it into a new session, rename or tag it, or delete it.

import type { SessionSummary } from "@argus/core";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "../engine/api.ts";
import { openRecording, reopen } from "../engine/runs.ts";
import { set, useApp } from "../engine/store.ts";

const when = (ms: number) => {
  const d = new Date(ms);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
};
const money = (n: number) => (n >= 0.01 ? `$${n.toFixed(2)}` : n > 0 ? "<$0.01" : "");

export function SessionList() {
  const [list, setList] = useState<SessionSummary[] | null>(null);
  const [q, setQ] = useState("");
  const session = useApp((s) => s.session);
  const rev = useApp((s) => s.session?.status);

  const refresh = useCallback(async () => setList(await api.sessions()), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh when the live session's status changes
  useEffect(() => {
    void refresh();
  }, [refresh, rev]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && set({ sessionsOpen: false });
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const busy = !!session && (session.status === "running" || session.status === "requires_action");
  const needle = q.trim().toLowerCase();
  const shown = (list ?? []).filter(
    (s) => !needle || s.title.toLowerCase().includes(needle) || s.tags.some((t) => t.toLowerCase().includes(needle)),
  );

  return (
    <section className="sessions" aria-label="Sessions">
      <div className="sessions-head">
        <input
          type="search"
          placeholder="Find a session or tag"
          aria-label="Find a session"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="button" className="linkbtn" onClick={() => set({ sessionsOpen: false })}>
          Close
        </button>
      </div>
      {busy && (
        <p className="sessions-note">The current session keeps working in the background if you open another.</p>
      )}
      {list === null ? (
        <p className="sessions-note">Loading…</p>
      ) : !shown.length ? (
        <p className="sessions-note">
          {list.length ? "No session matches." : "No sessions yet. Ask something to start one."}
        </p>
      ) : (
        <ul className="sessions-list">
          {shown.map((s) => (
            <SessionRow key={s.id} s={s} current={session?.id === s.id} busy={busy} onChange={refresh} />
          ))}
        </ul>
      )}
    </section>
  );
}

function SessionRow({
  s,
  current,
  busy,
  onChange,
}: {
  s: SessionSummary;
  current: boolean;
  busy: boolean;
  onChange: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(s.title);
  const [tags, setTags] = useState(s.tags.join(", "));
  const [working, setWorking] = useState(false);

  const act = async (fn: () => Promise<unknown>, what: string) => {
    setWorking(true);
    try {
      await fn();
      await onChange();
    } catch (err) {
      set({ notice: `Could not ${what}: ${(err as Error).message}` });
    } finally {
      setWorking(false);
    }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    const next = tags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    void act(() => api.setMeta(s.id, { title: title.trim() || s.title, tags: next }), "save that").then(() =>
      setEditing(false),
    );
  };
  const remove = () => {
    // deleting a recording cannot be undone, so it asks first
    if (!window.confirm(`Delete "${s.title}"? Its recording and work folder are removed for good.`)) return;
    void act(() => api.deleteSession(s.id), "delete it");
  };

  const facts = [
    when(s.updated),
    `${s.turns} turn${s.turns === 1 ? "" : "s"}`,
    s.agents.length > 1 ? s.agents.join(", ") : "",
    money(s.costUsd),
    s.forkedFrom ? "fork" : "",
    s.runtime === "fake" ? "fake" : "",
  ].filter(Boolean);

  return (
    <li className={`session${current ? " current" : ""}${s.open ? " open" : ""}`} data-session={s.id}>
      {editing ? (
        <form className="session-edit" onSubmit={save}>
          <input aria-label="Session name" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          <input
            aria-label="Tags, separated by commas"
            placeholder="tags, separated by commas"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
          />
          <div className="session-actions">
            <button type="submit" className="primary" disabled={working}>
              Save
            </button>
            <button type="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <button type="button" className="session-title" onClick={() => void openRecording(s.id)} title="Open it">
            {s.title}
          </button>
          <div className="session-facts">
            {s.open && <span className="session-live">{current ? "open here" : "open"}</span>}
            {facts.join(" · ")}
          </div>
          {s.tags.length > 0 && (
            <div className="session-tags">
              {s.tags.map((t) => (
                <span key={t} className="tag">
                  {t}
                </span>
              ))}
            </div>
          )}
          <div className="session-actions">
            <button
              type="button"
              className="primary"
              disabled={working || (current && s.open)}
              onClick={() => void act(() => reopen(s.id, "resume"), "resume it")}
              title={
                s.resumable ? "Pick it up where it left off" : "Start its agents again with the conversation so far"
              }
            >
              Resume
            </button>
            <button
              type="button"
              disabled={working}
              onClick={() => void act(() => reopen(s.id, "fork"), "fork it")}
              title="Start a new session from this one, leaving it as it is"
            >
              Fork
            </button>
            <button type="button" disabled={working} onClick={() => setEditing(true)}>
              Rename
            </button>
            <a
              href={`/api/recordings/${encodeURIComponent(`${s.id}.jsonl`)}?embed=1`}
              download={`${s.id}.jsonl`}
              title="Download its recording, with attachments under 1 MB embedded"
            >
              Download
            </a>
            <button type="button" className="danger" disabled={working || (s.open && busy)} onClick={remove}>
              Delete
            </button>
          </div>
        </>
      )}
    </li>
  );
}
