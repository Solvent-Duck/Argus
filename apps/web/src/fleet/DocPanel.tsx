// A file or a ticket beside the canvas, as an agent rewrites it: all of its text, what is going struck through, what is
// new written in where it goes. The text comes from the agent's own calls, so it is there before the file or the tracker
// has it. A call that arrives whole (a session in a terminal reports nothing sooner) is written out at reading speed.

import {
  addedIn,
  type DocLog,
  type DocOn,
  type DocRun,
  docName,
  docRuns,
  docText,
  filesOn,
  freshDocs,
  isDocument,
  logDocs,
  type RepoGroup,
  type SessionSummary,
  timeAgo,
  typeOut,
} from "@argus/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { Markdown } from "../chat/markdown.tsx";
import { api } from "../engine/api.ts";
import { openAt } from "../engine/goto.ts";
import { set } from "../engine/store.ts";
import { Panel } from "./LookPanel.tsx";
import { startedBy } from "./Tile.tsx";
import { useEvents } from "./useFleet.ts";

/** What is happening to a document, or last did. */
export function docStatus({ mark, f, now: busy }: DocOn, now: number): string {
  if (busy) return `${startedBy(f.session)} is ${mark.act === "write" ? "writing" : "reading"} it`;
  return `${mark.act === "write" ? "Written" : "Read"} ${timeAgo(mark.t, now)}`;
}

/** Who has it, and the way to where they did it. */
export function DocBy({ d, now }: { d: DocOn; now: number }) {
  const { session } = d.f;
  const go = () =>
    openAt(session, { step: d.mark.call }).catch((err) =>
      set({ notice: `Could not open that session: ${(err as Error).message}` }),
    );
  return (
    <span className={`doc-by${d.now ? " active" : ""}`}>
      <span className="fleet-dot" aria-hidden="true" />
      <span aria-live="polite">{docStatus(d, now)}</span>
      <button type="button" className="linkbtn" title="Go to this step on its canvas" onClick={() => void go()}>
        {session.title}
      </button>
    </span>
  );
}

export function FilePanel({ path, group, now }: { path: string; group: RepoGroup; now: number }) {
  const d = filesOn(group, now).find((x) => x.mark.file === path);
  if (!d) return null;
  const dir = path.slice(0, -docName(d.mark).length - 1);
  return (
    <Panel doc kind={dir ? `File in ${dir}` : "File"} title={docName(d.mark)} facts={<DocBy d={d} now={now} />}>
      <LiveDoc key={d.f.session.id} d={d} />
    </Panel>
  );
}

const freshLog = (s: SessionSummary): DocLog => freshDocs({ cwd: s.cwd, repo: s.repo });
/** A write this recent is shown being written, not as done. */
const JUST_MS = 12_000;

/** The text of a document as its last agent leaves it. `text`: what it holds now, where the page has it already. */
export function LiveDoc({ d, text }: { d: DocOn; text?: string }) {
  const s = d.f.session;
  const { file, ticket } = d.mark;
  const log = useEvents(s, freshLog, logDocs);
  const x = log?.touches.find((t) => (file ? t.file === file : t.ticket === ticket));
  const { call, status, typing } = x ?? {};

  // read again at each call and when it is over: that is when the file changes
  const [read, setRead] = useState<string | null>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the call and its state say when to read it again
  useEffect(() => {
    if (!file) return;
    let current = true;
    void api
      .file(s.id, file)
      .catch(() => null)
      .then((t) => current && setRead(t));
    return () => {
      current = false;
    };
  }, [s.id, file, call, status]);
  const now = file ? (read ?? undefined) : text || undefined;

  const doc = useMemo(() => x && docText(x, now), [x, now]);
  const runs = useMemo(() => (doc ? docRuns(doc, typing) : []), [doc, typing]);
  // decided once a call, when it is first seen
  const fresh = useRef<{ call: string; just: boolean }>(undefined);
  if (x && fresh.current?.call !== x.call)
    fresh.current = { call: x.call, just: !!typing || Date.now() - Date.parse(s.created) - x.t < JUST_MS };
  const typed = useTyped(addedIn(runs), call ?? "", !!fresh.current?.just);
  const shown = typeOut(runs, typed);

  // stays with the change until you scroll it yourself
  const top = useRef<HTMLDivElement>(null);
  const mine = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as it is typed, and at each new call
  useEffect(() => {
    if (mine.current) return;
    const el = top.current?.querySelector(".caret") ?? top.current?.querySelector(".add, .del");
    const body = top.current?.closest(".peek-body");
    if (!el || !body) return;
    const [r, b] = [el.getBoundingClientRect(), body.getBoundingClientRect()];
    const at = el.classList.contains("caret") ? r.bottom : r.top;
    if (at > b.bottom - 60 || at < b.top + 40) body.scrollTop += at - (b.top + b.height * 0.5);
  }, [typed, call, runs.length]);

  if (!log || (file && read === undefined)) return <p className="muted">Loading…</p>;
  if (!x || !doc || (!doc.after && !doc.before)) return <p className="muted">Its text is not on this machine.</p>;
  const words = !file || isDocument(file);
  const count = { add: lines(runs, "add"), del: lines(runs, "del") };
  return (
    <div
      ref={top}
      className={words ? "doc-text" : "doc-text code"}
      onWheel={() => {
        mine.current = true;
      }}
    >
      {count.add + count.del > 0 && (
        <p className="doc-count">
          {count.add > 0 && <span className="add">{`${count.add} ${count.add === 1 ? "line" : "lines"} added`}</span>}
          {count.del > 0 && <span className="del">{`${count.del} removed`}</span>}
          {doc.part && <span>Only what changed is shown: the rest of the text is not on this machine.</span>}
          {status === "failed" && <span className="del">This change failed.</span>}
        </p>
      )}
      {shown.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: runs only grow at the end, and hold no state
        <Run key={`${i}:${r.op}`} r={r} words={words} />
      ))}
    </div>
  );
}

const lines = (runs: readonly DocRun[], op: DocRun["op"]) =>
  runs.reduce((n, r) => n + (r.op === op ? r.text.split("\n").filter((l) => l.trim()).length : 0), 0);

function Run({ r, words }: { r: DocRun; words: boolean }) {
  if (!r.text.trim() && !r.caret) return words ? null : <pre>{r.text}</pre>;
  const inner = words ? <Markdown text={r.text} className="reader" /> : <pre>{r.text}</pre>;
  const cls = `doc-run ${r.op}${r.caret ? " caret" : ""}`;
  return r.op === "del" ? (
    <del className={cls}>{inner}</del>
  ) : r.op === "add" ? (
    <ins className={cls}>{inner}</ins>
  ) : (
    inner
  );
}

/** How much of `goal` characters to show: it catches up with a text as it grows, quickly when it is far behind. */
function useTyped(goal: number, key: string, from0: boolean): number {
  const [at, setAt] = useState({ key: "", n: 0 });
  const still = !from0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const n = at.key === key ? at.n : 0;
  useEffect(() => {
    if (still || n >= goal) return;
    const f = requestAnimationFrame(() => setAt({ key, n: Math.min(goal, n + Math.max(1.5, (goal - n) * 0.012)) }));
    return () => cancelAnimationFrame(f);
  }, [still, n, goal, key]);
  return still ? goal : Math.floor(n);
}
