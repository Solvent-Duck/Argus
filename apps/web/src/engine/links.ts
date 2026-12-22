// The sessions around the one on the canvas: which one started it, and which ones it started. The bridge knows both
// from the sessions' own reports, so the canvas can show where a run came from and what it led to.

import { useEffect } from "react";
import { api } from "./api.ts";
import { get, type SessionLinks, set, useApp } from "./store.ts";

/** The session on the canvas: the live one, or the one a recording is of. */
const shownSession = (s: ReturnType<typeof get>): string | null =>
  s.mode === "live"
    ? (s.watching ?? s.session?.id ?? null)
    : s.runId.startsWith("rec:")
      ? s.runId.slice(4).replace(/\.jsonl$/, "")
      : null;

export function useSessionLinks(): void {
  const id = useApp(shownSession);
  const rev = useApp((s) => s.fleetRev);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read them again whenever the bridge says a session changed
  useEffect(() => {
    if (!id) {
      if (get().links.startedBy || get().links.started) set({ links: {} });
      return;
    }
    let current = true;
    void api
      .sessions()
      .then((list) => {
        if (!current) return;
        const me = list.find((s) => s.id === id);
        const parent = me?.parent ? list.find((s) => s.id === me.parent) : undefined;
        const zero = Date.parse(me?.created ?? "");
        const started = list
          .filter((s) => s.parent === id)
          .map((s) => ({
            id: s.id,
            title: s.title,
            t: Math.max(0, Date.parse(s.created) - zero) || 0,
            ...(s.status ? { status: s.status } : {}),
          }))
          .sort((a, b) => a.t - b.t);
        const links: SessionLinks = {
          ...(parent ? { startedBy: { id: parent.id, title: parent.title } } : {}),
          ...(started.length ? { started } : {}),
        };
        // the scene is rebuilt when these change, so only when they really have
        if (JSON.stringify(links) !== JSON.stringify(get().links)) set({ links });
      })
      .catch(() => {}); // no bridge: a run on its own
    return () => {
      current = false;
    };
  }, [id, rev]);
}
