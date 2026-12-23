// What the navigator and the chat share: they are two sides of one panel.

import { type ReactNode, useRef } from "react";
import { set, useApp } from "../engine/store.ts";

/** Whether the panel shows the navigator: where you put it, or else on the fleet. It needs a bridge. */
export const useNavigator = (): boolean => useApp((s) => !!s.bridge && (s.nav ?? s.view === "fleet"));

/** The panel's head: which side it shows, and on phones the handle that opens it. */
export function PanelHead({ controls, children }: { controls: string; children: ReactNode }) {
  const bridge = useApp((s) => !!s.bridge);
  const sheetOpen = useApp((s) => s.sheetOpen);
  const nav = useNavigator();
  const drag = useRef<number | null>(null);
  return (
    <header
      // on phones, drag the header up to open the sheet and down to close it
      onPointerDown={(e) => {
        drag.current = e.clientY;
      }}
      onPointerUp={(e) => {
        const from = drag.current;
        drag.current = null;
        if (from === null) return;
        const dy = e.clientY - from;
        if (dy < -30) set({ sheetOpen: true });
        else if (dy > 30) set({ sheetOpen: false });
      }}
    >
      <button
        type="button"
        className="sheet-handle"
        aria-expanded={sheetOpen}
        aria-controls={controls}
        aria-label={sheetOpen ? "Collapse the chat" : "Expand the chat"}
        onClick={() => set({ sheetOpen: !sheetOpen })}
      />
      <h1 className={bridge ? "sr-only" : ""}>{nav ? "Navigator" : "Chat"}</h1>
      {bridge && (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring form semantics to a toolbar
        <div className="viewtoggle" role="group" aria-label="Talk to">
          <button className="chipbtn" type="button" aria-pressed={nav} onClick={() => set({ nav: true })}>
            Navigator
          </button>
          <button className="chipbtn" type="button" aria-pressed={!nav} onClick={() => set({ nav: false })}>
            Chat
          </button>
        </div>
      )}
      {children}
    </header>
  );
}

/** Something that went wrong, until it is dismissed. */
export function Notice() {
  const notice = useApp((s) => s.notice);
  if (!notice) return null;
  return (
    <p className="note error" role="alert">
      {notice}{" "}
      <button type="button" className="linkbtn" onClick={() => set({ notice: null })}>
        Dismiss
      </button>
    </p>
  );
}
