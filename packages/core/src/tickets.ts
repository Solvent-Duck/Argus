// The tickets a repository's work comes from, as a flow: what blocks what, left to right, each with the agent on it.
// Nothing here knows which tracker they came from; the bridge turns the tracker's own shape into `Ticket`.

import { type DocOn, ticketsOn } from "./docs.ts";
import type { FleetSession } from "./fleet.ts";

export interface Ticket {
  /** what people call it: "ARG-61" */
  id: string;
  title: string;
  url: string;
  /** the tracker's own name for its state, and what that means */
  state: string;
  kind: "todo" | "doing" | "done";
  /** the tickets it waits for */
  blockedBy: string[];
  description: string;
  assignee?: string;
  /** the branch the tracker suggests for it */
  branch?: string;
}
export interface TicketList {
  /** the tracker, and the part of it these are from: "Linear", "Sprint 14" */
  source: string;
  about: string;
  tickets: Ticket[];
  /** there are more than these */
  more: boolean;
  /** why there are none, when that is something to put right */
  note?: string;
}

/** Ids of tickets a text names, upper-cased: `me/arg-61-totals` names ARG-61. */
export const ticketIds = (text: string): string[] =>
  [...text.matchAll(/(?<![a-z0-9])([a-z][a-z0-9]{0,9}-[1-9]\d{0,5})(?![a-z0-9])/gi)].map((m) =>
    (m[1] ?? "").toUpperCase(),
  );

/** Which ticket each session is on: the one its branch, its task or its title names. */
export function ticketsBySession(list: TicketList, sessions: readonly FleetSession[]): Map<string, string> {
  const known = new Set(list.tickets.map((t) => t.id));
  const branches = new Map(list.tickets.flatMap((t) => (t.branch ? [[t.branch, t.id] as const] : [])));
  const out = new Map<string, string>();
  for (const { session: s } of sessions) {
    const id =
      branches.get(s.branch ?? "") ??
      [s.branch, s.task, s.title].flatMap((x) => ticketIds(x ?? "")).find((x) => known.has(x));
    if (id) out.set(s.id, id);
  }
  return out;
}

/**
 * A repository's tickets with those its agents read or wrote that the tracker did not list: Argus may have no key for it,
 * or the ticket was made a moment ago. What an agent just called a ticket is newer than what the tracker last said.
 */
export function withTouched(
  list: TicketList | undefined,
  sessions: readonly FleetSession[],
  now: number,
): TicketList | undefined {
  const on = ticketsOn(sessions, now);
  if (!on.size) return list;
  const known = new Set(list?.tickets.map((t) => t.id));
  const named = (list?.tickets ?? []).map((t) => {
    const m = on.get(t.id)?.mark;
    return m?.act === "write" && m.title ? { ...t, title: m.title } : t;
  });
  const more = [...on].flatMap(([id, { mark }]): Ticket[] =>
    known.has(id)
      ? []
      : [
          {
            id,
            title: mark.title ?? id,
            url: mark.url ?? "",
            state: "",
            kind: "todo",
            blockedBy: [],
            description: "",
          },
        ],
  );
  return { source: "", about: "", more: false, ...list, tickets: [...named, ...more] };
}

export interface TicketCard {
  ticket: Ticket;
  x: number;
  y: number;
  /** the sessions on it, the most urgent first */
  agents: FleetSession[];
  /** the last agent to read or write the ticket itself */
  doc?: DocOn;
}
export interface TicketFlow {
  cards: TicketCard[];
  /** from what blocks to what waits; `live` where an agent is on the one waiting */
  edges: { id: string; d: string; live: boolean }[];
  done: number;
  total: number;
  /** tickets left out, and the key that brings them in */
  more: number;
  toggle: string;
  w: number;
  h: number;
}

export const TICKET = { w: 208, h: 66, gapX: 40, gapY: 12, head: 44, min: 380 } as const;
/** Tickets shown before "more". */
const SHOWN = 12;

const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;

/** Lays the tickets out with their corner at the origin. Finished ones show only where something shown came of them. */
export function ticketFlow(
  list: TicketList,
  sessions: readonly FleetSession[],
  o: { open: ReadonlySet<string>; key: string; now: number },
): TicketFlow {
  const toggle = `tickets:${o.key}`;
  const on = ticketsBySession(list, sessions);
  const agents = (t: Ticket) => sessions.filter((f) => on.get(f.session.id) === t.id);
  const touched = ticketsOn(sessions, o.now);
  const rank = (t: Ticket) =>
    agents(t).length || touched.has(t.id) ? 0 : t.kind === "doing" ? 1 : t.kind === "todo" ? 2 : 3;
  const wanted = list.tickets.filter((t) => rank(t) < 3).sort((a, b) => rank(a) - rank(b));
  const main = o.open.has(toggle) ? wanted : wanted.slice(0, SHOWN);
  const blockers = new Set(main.flatMap((t) => t.blockedBy));
  const shown = [...main, ...list.tickets.filter((t) => t.kind === "done" && blockers.has(t.id) && !main.includes(t))];
  const byId = new Map(shown.map((t) => [t.id, t]));
  const from = (t: Ticket) => t.blockedBy.flatMap((id) => byId.get(id) ?? []);

  // a column after everything it waits for
  const cols = new Map<string, number>();
  const colOf = (t: Ticket): number => {
    const known = cols.get(t.id);
    if (known !== undefined) return known;
    cols.set(t.id, 0); // two that block each other: the first asked for goes first
    const col = Math.max(-1, ...from(t).map(colOf)) + 1;
    cols.set(t.id, col);
    return col;
  };
  shown.forEach(colOf);

  // tickets that hang together are laid out together, one such group under another; loose ones go in rows at the end
  const next = new Map<string, Ticket[]>();
  for (const t of shown) for (const b of from(t)) next.set(b.id, [...(next.get(b.id) ?? []), t]);
  const at = new Map<string, { x: number; y: number }>();
  const step = TICKET.h + TICKET.gapY;
  let top: number = TICKET.head;
  const loose: Ticket[] = [];
  const seen = new Set<string>();
  for (const first of shown) {
    if (seen.has(first.id)) continue;
    const together: Ticket[] = [];
    const todo = [first];
    for (let t = todo.pop(); t; t = todo.pop()) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      together.push(t);
      todo.push(...from(t), ...(next.get(t.id) ?? []));
    }
    if (together.length === 1) {
      loose.push(first);
      continue;
    }
    const last = Math.max(...together.map(colOf));
    let bottom = top;
    for (let c = 0; c <= last; c++) {
      // each beside the middle of what it waits for, as far as the one above it leaves room
      const col = together
        .filter((t) => colOf(t) === c)
        .map((t) => ({ t, y: mean(from(t).flatMap((b) => at.get(b.id)?.y ?? [])) || top }))
        .sort((a, b) => a.y - b.y);
      let y = Math.max(top, Math.min(...col.map((x) => x.y)) - ((col.length - 1) * step) / 2);
      for (const x of col) {
        y = Math.max(y, col.length > 1 ? y : x.y);
        at.set(x.t.id, { x: c * (TICKET.w + TICKET.gapX), y });
        y += step;
      }
      bottom = Math.max(bottom, y);
    }
    top = bottom + TICKET.gapY;
  }
  loose.forEach((t, i) => {
    at.set(t.id, { x: (i % 3) * (TICKET.w + TICKET.gapX), y: top + Math.floor(i / 3) * step });
  });
  const cards = shown.map((t): TicketCard => {
    const doc = touched.get(t.id);
    return { ticket: t, agents: agents(t), ...(doc ? { doc } : {}), ...(at.get(t.id) ?? { x: 0, y: top }) };
  });
  const edges = shown.flatMap((t) =>
    from(t).flatMap((b) => {
      const [p, q] = [at.get(b.id), at.get(t.id)];
      if (!p || !q) return [];
      const [x1, y1, x2, y2] = [p.x + TICKET.w, p.y + TICKET.h / 2, q.x, q.y + TICKET.h / 2];
      const bend = (x2 - x1) / 2;
      return [
        {
          id: `${b.id}>${t.id}`,
          d: `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`,
          live: agents(t).length > 0,
        },
      ];
    }),
  );
  const more = wanted.length - main.length;
  const bottom = Math.max(TICKET.head, ...cards.map((c) => c.y + TICKET.h));
  return {
    cards,
    edges,
    done: list.tickets.filter((t) => t.kind === "done").length,
    total: list.tickets.length,
    more,
    toggle,
    w: Math.max(TICKET.min, ...cards.map((c) => c.x + TICKET.w)),
    h: bottom + (more ? 34 : 0),
  };
}
