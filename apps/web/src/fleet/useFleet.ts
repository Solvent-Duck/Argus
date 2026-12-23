// Every session, read from the bridge again whenever it says one changed, and arranged as the fleet.

import {
  buildFleet,
  type Fleet,
  type FleetGrouping,
  type RepoGroup,
  type RepoHistory,
  type SessionSummary,
  type SessionTrail,
  type TicketList,
} from "@argus/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../engine/api.ts";
import { useApp } from "../engine/store.ts";

export function useFleet(grouping: FleetGrouping = "repo"): {
  list: SessionSummary[] | null;
  now: number;
  fleet: Fleet;
} {
  const rev = useApp((s) => s.fleetRev);
  const bridge = useApp((s) => !!s.bridge);
  const [list, setList] = useState<SessionSummary[] | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // biome-ignore lint/correctness/useExhaustiveDependencies: read the list again whenever the bridge says it changed
  useEffect(() => {
    if (!bridge) return;
    let current = true;
    void api
      .sessions()
      .then((l) => {
        if (!current) return;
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
  const [known, setKnown] = useState<ReadonlyMap<string, RepoHistory>>(new Map());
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
  return known;
}

/** The trails of the sessions shown, by id. Read again as the clock ticks, those that did something since. */
export function useTrails(sessions: readonly SessionSummary[], now: number): ReadonlyMap<string, SessionTrail> {
  const [known, setKnown] = useState<ReadonlyMap<string, SessionTrail>>(new Map());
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
  return known;
}

/** The tickets of the repository shown on its own; the bridge asks the tracker at most once a minute. */
export function useTickets(path: string | undefined, now: number): TicketList | undefined {
  const [known, setKnown] = useState<{ path: string; list: TicketList }>();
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
  return known?.path === path ? known?.list : undefined;
}
