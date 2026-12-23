// The navigator's panel: say what you want to see and the canvas goes there. What it names is a link to it, and each
// place it went is one to go back to. To speak to an agent, go to it and press "Talk to it": the panel turns to its chat.

import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Glyph } from "../canvas/glyphs.tsx";
import { Markdown } from "../chat/markdown.tsx";
import { Notice, PanelHead } from "../chat/Panel.tsx";
import { goPlaces } from "../engine/places.ts";
import { set, useApp } from "../engine/store.ts";
import { ask, type Said, startOver, stopAsking, useNav } from "./ask.ts";

const FIRST = ["Who is waiting for someone?", "What was committed in the last hour?", "What failed?"];

const go = (paths: string[]) => {
  set({ following: null });
  void goPlaces(paths).catch((err) => set({ notice: `Could not go there: ${(err as Error).message}` }));
};

export function Navigator({ shown }: { shown: boolean }) {
  const { log, busy, looking } = useNav();
  const sheetOpen = useApp((s) => s.sheetOpen);
  const [q, setQ] = useState("");
  const logRef = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: stay at the newest line
  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight);
  }, [log, looking, shown, sheetOpen]);

  const send = () => {
    if (busy || !q.trim()) return;
    void ask(q.trim());
    setQ("");
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  };
  const last = log.findLast((x) => x.who === "navigator" || x.who === "error");

  return (
    <aside id="navigator" aria-label="Navigator" data-sheet={sheetOpen ? "open" : "closed"} hidden={!shown}>
      <PanelHead controls="navlog">
        {log.length > 0 && (
          <button type="button" className="linkbtn" onClick={startOver}>
            Start over
          </button>
        )}
      </PanelHead>
      {last && "text" in last && (
        <button type="button" className="sheet-peek" onClick={() => set({ sheetOpen: true })}>
          {last.text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")}
        </button>
      )}
      <div id="navlog" ref={logRef} aria-live="polite">
        {!log.length && (
          <div className="nav-first">
            <p>Say what you want to see, and the canvas goes there.</p>
            {FIRST.map((x) => (
              <button key={x} type="button" className="linkbtn" onClick={() => void ask(x)}>
                {x}
              </button>
            ))}
          </div>
        )}
        {log.map((x, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: what was said stays where it is
          <Line key={i} x={x} />
        ))}
        {busy && (
          <p className="nav-looking" role="status">
            {looking ? `Looking at ${looking}` : "Looking"}…
          </p>
        )}
        {shown && <Notice />}
      </div>
      <form
        className="nav-ask"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="composer-box">
          <textarea
            className="nav-q"
            rows={1}
            value={q}
            aria-label="Where to"
            placeholder="Find an agent, a ticket, a file…"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
          />
          <div className="composer-bar">
            <span className="bar-gap" />
            {busy ? (
              <button className="nav-send" type="button" aria-label="Stop looking" onClick={stopAsking}>
                <Glyph name="stop" />
              </button>
            ) : (
              <button className="nav-send" type="submit" aria-label="Go" disabled={!q.trim()}>
                <Glyph name="send" />
              </button>
            )}
          </div>
        </div>
      </form>
    </aside>
  );
}

function Line({ x }: { x: Said }) {
  if (x.who === "went") {
    const [one] = x.places;
    const label = x.places.length > 1 ? `Showing ${x.places.length} places` : `Went to ${one?.name}`;
    return (
      <button type="button" className="nav-went" title="Go there again" onClick={() => go(x.places.map((p) => p.at))}>
        {label}
      </button>
    );
  }
  if (x.who === "you") return <div className="msg-user">{x.text}</div>;
  if (x.who === "error") return <p className="note error">{x.text}</p>;
  return <Markdown text={x.text} className="nav-said" onPlace={(at) => go([at])} />;
}
