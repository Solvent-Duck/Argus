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
  withTouched,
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
  ticketFlow(l, sessions, { open: new Set(open), key: "shop", now: 0 });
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

  it("are named on the row of the agent on each", () => {
    const sessions = ["shop-1", "main"].map((branch, i) => agent(`s${i}`, { branch }));
    const g = { key: "shop", name: "shop", detail: "", sessions };
    const { rows } = agentRows(g, new Map(), null, { open: new Set(), aspect: 1.6, tickets: list(ticket(1)) });
    expect(rows.map((r) => r.ticket)).toEqual(["SHOP-1", undefined]);
  });
});

describe("tickets agents read and wrote", () => {
  const docs = [{ ticket: "SHOP-9", title: "Plan the sprint", act: "write" as const, call: "c", t: 0, open: true }];
  it("are drawn though the tracker did not list them, and say who is on them", () => {
    const on = [agent("a", { docs })];
    const f = flow(withTouched(undefined, on, 0) as TicketList, on);
    expect(card(f, 9)).toMatchObject({ ticket: { title: "Plan the sprint" }, doc: { now: true } });
    expect(withTouched(undefined, [agent("b")], 0)).toBeUndefined();
  });
  it("go by the title an agent just gave them", () => {
    const l = withTouched(list(ticket(9)), [agent("a", { docs })], 0);
    expect(l?.tickets.map((t) => t.title)).toEqual(["Plan the sprint"]);
  });
});
