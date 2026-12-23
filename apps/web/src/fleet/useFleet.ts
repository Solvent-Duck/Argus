// Every session, read from the bridge again whenever it says one changed, and arranged as the fleet.

import {
  type AgentEvent,
  buildFleet,
  type Fleet,
  type FleetGrouping,
  parseJsonl,
  type RepoGroup,
  type RepoHistory,
  type SessionSummary,
  type SessionTrail,
  type TicketList,
  upgradeEvent,
} from "@argus/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../engine/api.ts";
import { useApp } from "../engine/store.ts";

/** What was last read, so that going in and out of an agent finds the fleet as it was left, not loading. */
const kept: {
  list: SessionSummary[] | null;
  histories: ReadonlyMap<string, RepoHistory>;
  trails: ReadonlyMap<string, SessionTrail>;
  tickets?: { path: string; list: TicketList } | undefined;
} = { list: null, histories: new Map(), trails: new Map() };

export function useFleet(grouping: FleetGrouping = "repo"): {
  list: SessionSummary[] | null;
  now: number;
  fleet: Fleet;
} {
  const rev = useApp((s) => s.fleetRev);
  const bridge = useApp((s) => !!s.bridge);
  const [list, setList] = useState(kept.list);
  const [now, setNow] = useState(() => Date.now());

  // biome-ignore lint/correctness/useExhaustiveDependencies: read the list again whenever the bridge says it changed
  useEffect(() => {
    if (!bridge) return;
    let current = true;
    void api
      .sessions()
      .then((l) => {
        if (!current) return;
        kept.list = l;
        setList(l);
        setNow(Date.now());
      })
      .catch(() => {}); // the bridge went away: what was last known stays
    return () => {
      current = false;
    };
  }, [rev, bridge]);

  // "5m ago" and a session going quiet change with the clock, not with an event
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(t);
  }, []);

  const fleet = useMemo(() => buildFleet(list ?? [], now, grouping), [list, now, grouping]);
  return { list, now, fleet };
}

/**
 * The git history of every repository on this machine that has a session, by group key. Read again as the clock ticks
 * (`now`) and as sessions change: a commit or a new branch is not an event the bridge hears of.
 */
export function useHistories(groups: readonly RepoGroup[], now: number): ReadonlyMap<string, RepoHistory> {
  const [known, setKnown] = useState(kept.histories);
  const paths = JSON.stringify(groups.flatMap((g) => (g.path ? [[g.key, g.path]] : [])));
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` is when to read them again
  useEffect(() => {
    let current = true;
    void Promise.all(
      (JSON.parse(paths) as [string, string][]).map(
        async ([key, path]) => [key, await api.history(path).catch(() => null)] as const,
      ),
    ).then((read) => {
      if (!current) return;
      const next = new Map(read.flatMap(([k, h]) => (h ? [[k, h] as const] : [])));
      // the same history again is no reason to lay the trees out again
      setKnown((was) => (JSON.stringify([...was]) === JSON.stringify([...next]) ? was : next));
    });
    return () => {
      current = false;
    };
  }, [paths, now]);
  kept.histories = known;
  return known;
}

/** The trails of the sessions shown, by id. Read again as the clock ticks, those that did something since. */
export function useTrails(sessions: readonly SessionSummary[], now: number): ReadonlyMap<string, SessionTrail> {
  const [known, setKnown] = useState(kept.trails);
  /** when each had last done something, as of what was read */
  const read = useRef(new Map<string, number>());
  const ids = sessions.map((s) => s.id).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: a session's every event is not worth a reading; the tick is
  useEffect(() => {
    for (const s of sessions) {
      if (read.current.get(s.id) === s.updated) continue;
      read.current.set(s.id, s.updated);
      void api
        .trail(s.id)
        .catch(() => null)
        .then((t) => {
          if (t) setKnown((was) => new Map(was).set(s.id, t));
          else read.current.delete(s.id); // try again at the next tick
        });
    }
  }, [ids, now]);
  kept.trails = known;
  return known;
}

/** The tickets of the repository shown on its own; the bridge asks the tracker at most once a minute. */
export function useTickets(path: string | undefined, now: number): TicketList | undefined {
  const [known, setKnown] = useState(kept.tickets);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` is when to read them again
  useEffect(() => {
    if (!path) return;
    let current = true;
    void api
      .tickets(path)
      .catch(() => null)
      .then((list) => {
        if (!current) return;
        setKnown((was) => {
          if (!list) return undefined;
          return was?.path === path && JSON.stringify(was.list) === JSON.stringify(list) ? was : { path, list };
        });
      });
    return () => {
      current = false;
    };
  }, [path, now]);
  if (path) kept.tickets = known;
  return known?.path === path ? known?.list : undefined;
}

/**
 * Follows a session's events into whatever `add` folds them into: live where the bridge has it, from its recording
 * where it is over. `fresh` and `add` are the same functions each time.
 */
export function useEvents<T extends object>(
  s: SessionSummary,
  fresh: (s: SessionSummary) => T,
  add: (to: T, e: AgentEvent) => unknown,
): T | null {
  const [shown, setShown] = useState<T | null>(null);
  const live = s.open || s.origin === "external";
  // biome-ignore lint/correctness/useExhaustiveDependencies: another session starts over; news of this one does not
  useEffect(() => {
    setShown(null);
    const d = fresh(s);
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
      if (r?.ok) for (const e of parseJsonl(await r.text())) add(d, e);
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
          add(d, e);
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
