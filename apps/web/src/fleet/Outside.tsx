// What may leave this machine, said where every session is seen: "Local only", or the repositories someone named with
// `npm run share`. It opens on what that covers and what it does not. The list is changed from a terminal, never from
// here, so it is read again whenever the page is come back to, and every half minute.

import { useEffect, useRef, useState } from "react";
import { type BridgeInfo, get, set, useApp } from "../engine/store.ts";

async function refresh(): Promise<void> {
  try {
    const r = await fetch("/api/health");
    if (!r.ok) return;
    const { shares, linear } = (await r.json()) as BridgeInfo;
    const bridge = get().bridge;
    if (bridge && JSON.stringify([shares, linear]) !== JSON.stringify([bridge.shares, bridge.linear]))
      set({ bridge: { ...bridge, shares, linear } });
  } catch {
    /* the next one tries again */
  }
}

export function Outside() {
  const shares = useApp((s) => s.bridge?.shares);
  const linear = useApp((s) => s.bridge?.linear);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void refresh();
    const again = () => void (document.visibilityState === "visible" && refresh());
    const timer = setInterval(again, 30_000);
    window.addEventListener("focus", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    void refresh();
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      box.current?.querySelector("button")?.focus();
    };
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", away, { capture: true });
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", away, { capture: true });
    };
  }, [open]);

  // a bridge from before this cannot say
  if (!shares) return null;
  const local = shares.length === 0;
  const more = `${shares[0]}${shares.length > 1 ? ` +${shares.length - 1}` : ""}`;
  return (
    <div className="outside" ref={box}>
      <button
        className="chipbtn"
        type="button"
        // the whole of it, also where the label is cut short
        aria-label={local ? "Local only" : `May report out: ${more}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="What may leave this machine"
        onClick={() => setOpen(!open)}
      >
        {local ? (
          "Local only"
        ) : (
          <>
            May report out
            <span className="outside-which">: {more}</span>
          </>
        )}
      </button>
      {open && (
        <div className="outside-panel" role="dialog" aria-label="What may leave this machine">
          <h2>{local ? "Sessions stay on this machine" : "These may report off this machine"}</h2>
          {local ? (
            <p>Argus sends no session or repository to a relay or another machine.</p>
          ) : (
            <>
              <ul>
                {shares.map((r) => (
                  <li key={r}>
                    <code>{r}</code>
                  </li>
                ))}
              </ul>
              <p>Only where an address is set. Every other repository stays here.</p>
            </>
          )}
          <p className="muted">
            Agents still send what they read to their own model providers, and Argus sums up their answers with Claude.
            {linear && " Tickets are looked up in Linear by team and number."}
          </p>
          <p>{local ? "To let one repository report out:" : "To stop all of them:"}</p>
          <p>
            <code>{local ? "npm run share -- allow owner/name" : "npm run share -- local"}</code>
          </p>
        </div>
      )}
    </div>
  );
}
