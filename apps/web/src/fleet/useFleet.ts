// Every session, read from the bridge again whenever it says one changed, and arranged as the fleet.

import { buildFleet, type Fleet, type FleetGrouping, type SessionSummary } from "@argus/core";
import { useEffect, useMemo, useState } from "react";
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
