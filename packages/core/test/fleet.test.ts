import { describe, expect, it } from "vitest";
import { buildFleet, FLEET_RECENT_MS, FLEET_STALE_MS, fleetAttention, type SessionSummary } from "../src/index.ts";

const NOW = 1_800_000_000_000;
const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  title: id,
  tags: [],
  created: new Date(NOW - 60_000).toISOString(),
  updated: NOW - 1000,
  turns: 1,
  costUsd: 0,
  agents: ["Claude"],
  resumable: false,
  work: id,
  ...over,
});

describe("fleet", () => {
  it("reads attention from what a session last reported", () => {
    expect(fleetAttention(session("a", { status: "requires_action" }), NOW)).toBe("input");
    expect(fleetAttention(session("a", { status: "running" }), NOW)).toBe("active");
    expect(fleetAttention(session("a", { status: "idle" }), NOW)).toBe("idle");
    expect(fleetAttention(session("a"), NOW)).toBe("idle");
  });

  it("shows a session that stopped reporting as idle rather than working forever", () => {
    const quiet = session("a", { status: "running", updated: NOW - FLEET_STALE_MS - 1 });
    expect(fleetAttention(quiet, NOW)).toBe("idle");
  });

  it("groups by repository, then branch, most urgent first", () => {
    const fleet = buildFleet(
      [
        session("shop-main", { repo: "/code/shop", branch: "main", status: "idle" }),
        session("shop-fix", { repo: "/code/shop", branch: "fix/cart", status: "running" }),
        session("shop-fix-2", { repo: "/code/shop", branch: "fix/cart", status: "requires_action" }),
        session("api", { repo: "/code/api", branch: "main", status: "running" }),
        session("loose", { status: "idle" }),
      ],
      NOW,
    );
    expect(fleet).toMatchObject({ total: 5, input: 1, active: 2 });
    expect(fleet.repos.map((r) => r.name)).toEqual(["shop", "api", "No repository"]);
    const shop = fleet.repos[0];
    expect(shop?.branches.map((b) => b.branch)).toEqual(["fix/cart", "main"]);
    expect(shop?.branches[0]?.sessions.map((f) => f.session.id)).toEqual(["shop-fix-2", "shop-fix"]);
  });

  it("leaves out sessions that finished long ago, but never one that is waiting or working", () => {
    const old = NOW - FLEET_RECENT_MS - 1;
    const fleet = buildFleet(
      [
        session("done-long-ago", { updated: old, status: "idle" }),
        session("never-took-a-turn", { turns: 0, status: "closed" }),
        session("still-waiting", { updated: old, status: "requires_action" }),
      ],
      NOW,
    );
    expect(fleet.repos.flatMap((r) => r.branches.flatMap((b) => b.sessions.map((f) => f.session.id)))).toEqual([
      "still-waiting",
    ]);
  });
});
