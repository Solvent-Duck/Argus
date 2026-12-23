import { describe, expect, it } from "vitest";
import {
  agentRows,
  type FleetSession,
  TICKET,
  type Ticket,
  type TicketFlow,
  type TicketList,
  ticketFlow,
  ticketIds,
  ticketsBySession,
} from "../src/index.ts";

const ticket = (n: number, over: Partial<Ticket> = {}): Ticket => ({
  id: `SHOP-${n}`,
  title: `Ticket ${n}`,
  url: `https://linear.app/x/issue/SHOP-${n}`,
  state: "Todo",
  kind: "todo",
  blockedBy: [],
  description: "",
  ...over,
});
const list = (...tickets: Ticket[]): TicketList => ({ source: "Linear", about: "Sprint 14", tickets, more: false });
const agent = (id: string, over: Record<string, unknown> = {}): FleetSession =>
  ({ session: { id, title: id, ...over }, attention: "active", children: [] }) as unknown as FleetSession;
const flow = (l: TicketList, sessions: FleetSession[] = [], open: string[] = []) =>
  ticketFlow(l, sessions, { open: new Set(open), key: "shop" });
const card = (f: TicketFlow, n: number) => {
  const c = f.cards.find((x) => x.ticket.id === `SHOP-${n}`);
  if (!c) throw new Error(`no ${n}`);
  return c;
};

describe("tickets", () => {
  it("reads ticket ids out of branches and titles, and nothing that only looks like one", () => {
    expect(ticketIds("me/shop-41-cart-totals")).toEqual(["SHOP-41"]);
    expect(ticketIds("Fix SHOP-41 and API-7")).toEqual(["SHOP-41", "API-7"]);
    expect(ticketIds("feat/run-canvas-flow")).toEqual([]);
    expect(ticketIds("release-0 v1-2x")).toEqual([]);
  });

  it("puts a session on the ticket its branch names, else its task, else its title", () => {
    const l = list(ticket(1), ticket(2), ticket(3), ticket(4, { branch: "me/wallet" }));
    const on = ticketsBySession(l, [
      agent("a", { branch: "me/shop-1-x", title: "SHOP-2" }),
      agent("b", { branch: "main", task: "shop-2" }),
      agent("c", { branch: "main", title: "Do SHOP-3" }),
      agent("d", { branch: "me/wallet" }),
      agent("e", { branch: "shop-99" }),
    ]);
    expect(Object.fromEntries(on)).toEqual({ a: "SHOP-1", b: "SHOP-2", c: "SHOP-3", d: "SHOP-4" });
  });

  it("flows left to right from what blocks to what waits, without overlap", () => {
    const f = flow(
      list(
        ticket(1, { kind: "done" }),
        ticket(2, { kind: "doing", blockedBy: ["SHOP-1"] }),
        ticket(3, { blockedBy: ["SHOP-2"] }),
        ticket(4, { blockedBy: ["SHOP-2"] }),
        ticket(5, { blockedBy: ["SHOP-2"] }),
        ticket(6),
      ),
      [agent("a", { branch: "shop-2" })],
    );
    const xs = [1, 2, 3].map((n) => card(f, n).x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(new Set(xs).size).toBe(3);
    expect(f.edges.map((e) => [e.id, e.live])).toContainEqual(["SHOP-1>SHOP-2", true]);
    expect(f.edges).toHaveLength(4);
    for (const a of f.cards)
      for (const b of f.cards)
        if (a !== b) expect(Math.abs(a.x - b.x) >= TICKET.w || Math.abs(a.y - b.y) >= TICKET.h).toBe(true);
    for (const c of f.cards) expect(c.y + TICKET.h).toBeLessThanOrEqual(f.h);
  });

  it("shows what is finished only where something open came of it, and counts it all", () => {
    const f = flow(
      list(ticket(1, { kind: "done" }), ticket(2, { kind: "done" }), ticket(3, { blockedBy: ["SHOP-1"] })),
    );
    expect(f.cards.map((c) => c.ticket.id).sort()).toEqual(["SHOP-1", "SHOP-3"]);
    expect(f).toMatchObject({ done: 2, total: 3 });
  });

  it("keeps the tickets agents are on when there are many, and brings in the rest when asked", () => {
    const l = list(...Array.from({ length: 20 }, (_, i) => ticket(i + 1)));
    const on = [agent("a", { branch: "shop-20" })];
    const f = flow(l, on);
    expect(f.more).toBe(8);
    expect(card(f, 20).agents).toHaveLength(1);
    expect(flow(l, on, [f.toggle])).toMatchObject({ more: 0, cards: { length: 20 } });
  });

  it("survives two tickets that block each other", () => {
    expect(flow(list(ticket(1, { blockedBy: ["SHOP-2"] }), ticket(2, { blockedBy: ["SHOP-1"] }))).cards).toHaveLength(
      2,
    );
  });

  it("takes one cell beside three agents, two by two, and comes after them in one column", () => {
    const sessions = ["shop-1", "shop-2", "main"].map((branch, i) => agent(`s${i}`, { branch }));
    const g = { key: "shop", name: "shop", detail: "", sessions };
    const at = (aspect: number) =>
      agentRows(g, new Map(), null, {
        open: new Set(),
        tree: { w: 1200, h: 300 },
        aspect,
        tickets: list(ticket(1), ticket(2)),
      });
    const wide = at(1.6);
    const cells = [wide.tickets, ...wide.rows];
    expect(new Set(cells.map((c) => c?.x)).size).toBe(2);
    // two in each column, one under the other
    for (const x of new Set(cells.map((c) => c?.x))) expect(cells.filter((c) => c?.x === x)).toHaveLength(2);
    expect(wide.tickets?.y).toBe(wide.rows[0]?.y);
    expect(wide.rows.map((r) => r.ticket)).toEqual(["SHOP-1", "SHOP-2", undefined]);
    const tall = at(0.6);
    expect(tall.tickets?.y).toBeGreaterThan(tall.rows[2]?.y ?? 0);
  });
});
