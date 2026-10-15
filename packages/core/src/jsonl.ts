import { type AgentEvent, upgradeEvent } from "./events.ts";

/** Parses newline-delimited JSON, skipping blank and malformed lines and upgrading v1 events. */
export const parseJsonl = (txt: string): AgentEvent[] =>
  txt
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((l) => {
      try {
        const v: unknown = JSON.parse(l);
        if (!v || typeof v !== "object" || typeof (v as { type?: unknown }).type !== "string") return [];
        const up = upgradeEvent(v as AgentEvent);
        return up ? [up] : [];
      } catch {
        return [];
      }
    });

/** Events without `_t` (raw `claude -p` output) are spaced evenly so they still replay. */
export function normalizeTimes(list: AgentEvent[], step = 600): AgentEvent[] {
  let t = 0;
  return list.map((e) => {
    if (typeof e._t === "number") {
      t = e._t;
      return e;
    }
    const out = { ...e, _t: t };
    t += step;
    return out;
  });
}
