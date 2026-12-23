// Goes along with an agent as it works: to the document it reads or writes, then to the ticket it turns to, each opened
// beside the canvas. It keeps up with one agent (whoever you last sent a message), or on the fleet with whoever is at
// work. Moving about yourself stops it.

import { addresses, type DocMark, repoGroups, repoKey, type SessionSummary, worthFollowing } from "@argus/core";
import { useEffect, useRef } from "react";
import { isTyping } from "../canvas/camera.ts";
import { goPlaces } from "../engine/places.ts";
import { get, set, useApp } from "../engine/store.ts";
import { useFleet } from "./useFleet.ts";

/** Long enough at each place to see what it is; a place left behind by more than this many others is skipped. */
const STAY_MS = 2600;
const BEHIND = 2;
/** What was touched this lately when you start following is where the work is. */
const RECENT_MS = 15_000;
/** The page has opened: following from here on is something you asked for. */
let opened = false;

export function Follower() {
  const who = useApp((s) => s.following);
  const fleet = useApp((s) => s.view === "fleet");
  const asked = opened;
  useEffect(() => {
    opened = true;
  }, []);
  // whoever is at work is a matter for the fleet; an agent you spoke to is followed from wherever you are
  return who && (fleet || who !== "any") ? <Following key={who} who={who} asked={asked} /> : null;
}

function Following({ who, asked }: { who: string; asked: boolean }) {
  // the page opens on everything, and leaves it only for something that happens after
  const since = useRef(asked ? Date.now() - RECENT_MS : Number.POSITIVE_INFINITY);
  const { list, fleet } = useFleet();
  const seen = useRef<Set<string> | null>(null);
  const next = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (!list) return;
    const marks = list
      .filter((s) => who === "any" || s.id === who)
      .flatMap((s) => (s.docs ?? []).filter(worthFollowing).map((m): [SessionSummary, DocMark] => [s, m]))
      .sort(([, a], [, b]) => a.t - b.t);
    const known = seen.current;
    const news = known ? marks.filter(([, m]) => !known.has(m.call)) : marks.filter(([, m]) => m.t > since.current);
    seen.current = new Set([...(known ?? []), ...marks.map(([, m]) => m.call)]);
    const at = addresses(repoGroups(fleet));
    for (const [s, { file, ticket }] of news) {
      const path = at.write({ repo: repoKey(s), ...(file ? { file } : { ticket: ticket ?? "" }) });
      if (next.current.at(-1) !== path) next.current.push(path);
    }
    next.current = next.current.slice(-BEHIND);
    const go = () => {
      const path = next.current.shift();
      timer.current = undefined;
      if (!path) return;
      const { nav, view } = get();
      // the panel stays on what it showed: the chat you asked in, or the navigator
      void goPlaces([path], nav ?? view === "fleet").catch(() => {});
      timer.current = setTimeout(go, STAY_MS);
    };
    if (!timer.current) go();
  }, [list, fleet, who]);

  useEffect(() => {
    const stop = (e: Event) => {
      const el = e.target instanceof Element ? e.target : null;
      const yours =
        e instanceof KeyboardEvent
          ? !isTyping(e) && ["Escape", "n", "p"].includes(e.key)
          : el?.closest("#fleet, #viewport, #board, .peek-close") && !el.closest("[data-follow]");
      if (yours) set({ following: null });
    };
    const on = ["pointerdown", "wheel", "keydown"] as const;
    for (const k of on) window.addEventListener(k, stop, { capture: true, passive: true });
    return () => {
      clearTimeout(timer.current);
      timer.current = undefined;
      for (const k of on) window.removeEventListener(k, stop, { capture: true });
    };
  }, []);
  return null;
}
