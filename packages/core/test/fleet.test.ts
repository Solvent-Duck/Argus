import { describe, expect, it } from "vitest";
import {
  buildFleet,
  FLEET,
  FLEET_RECENT_MS,
  FLEET_STALE_MS,
  type FleetSession,
  fleetAttention,
  fleetScene,
  repositoryOf,
  type SessionSummary,
  whoWaits,
} from "../src/index.ts";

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
const ids = (list: FleetSession[]) => list.map((f) => f.session.id);
/** A tree as text: `a(b(c) d)`. */
const tree = (f: FleetSession): string =>
  f.children.length ? `${f.session.id}(${f.children.map(tree).join(" ")})` : f.session.id;

describe("fleet", () => {
  it("reads attention from what a session last reported", () => {
    expect(fleetAttention(session("a", { status: "requires_action" }), NOW)).toBe("input");
    expect(fleetAttention(session("a", { status: "running" }), NOW)).toBe("active");
    expect(fleetAttention(session("a", { status: "idle" }), NOW)).toBe("idle");
    expect(fleetAttention(session("a"), NOW)).toBe("idle");
  });

  it("lines up who waits, the longest first", () => {
    const at = (id: string, updated: number, status = "requires_action") => session(id, { status, updated } as never);
    const all = buildFleet([at("b", NOW - 5), at("c", NOW - 90, "running"), at("a", NOW - 50)], NOW);
    const list = all.groups.flatMap((g) => g.subgroups.flatMap((x) => x.roots));
    expect(ids(whoWaits(list))).toEqual(["a", "b"]);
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
    expect(fleet).toMatchObject({ total: 5, input: 1, active: 2, tasks: false });
    expect(fleet.groups.map((g) => g.name)).toEqual(["shop", "api", "No repository"]);
    const shop = fleet.groups[0];
    expect(shop?.detail).toBe("/code/shop");
    expect(shop?.subgroups.map((b) => b.name)).toEqual(["fix/cart", "main"]);
    expect(ids(shop?.subgroups[0]?.roots ?? [])).toEqual(["shop-fix-2", "shop-fix"]);
  });

  it("names a repository by its remote, whatever form the address takes", () => {
    for (const url of [
      "https://github.com/Acme/shop",
      "https://github.com/Acme/shop.git",
      "https://github.com/Acme/shop/",
      "git@github.com:Acme/shop.git",
      "ssh://git@github.com:22/Acme/shop.git",
      "https://someone:a-secret@github.com/Acme/shop.git\n",
      "http://local_proxy@127.0.0.1:38291/git/Acme/shop",
    ])
      expect(repositoryOf(url), url).toBe("Acme/shop");
    // a remote that is a folder names nothing on another machine, and nothing odd gets through
    for (const url of [
      "",
      "/srv/git/shop.git",
      "../shop",
      "file:///srv/git/shop",
      "C:\\git\\shop",
      "shop",
      "https://x/a b/c",
    ])
      expect(repositoryOf(url), url).toBe("");
  });

  it("puts one repository's sessions together wherever they run, by its remote", () => {
    const fleet = buildFleet(
      [
        session("here", { repo: "/Users/me/shop", repository: "Acme/shop", branch: "main" }),
        session("cloud", { repo: "/home/user/shop", repository: "acme/shop", branch: "main", host: "vm" }),
        session("other", { repo: "/Users/me/blog", repository: "Acme/blog", branch: "main" }),
        // no remote: still told by its folder, apart from a repository of the same name
        session("local-only", { repo: "/Users/me/scratch/shop", branch: "main" }),
      ],
      NOW,
    );
    expect(fleet.groups.map((g) => [g.name, g.detail, g.subgroups.flatMap((b) => ids(b.roots)).sort()])).toEqual([
      ["shop", "Acme/shop", ["cloud", "here"]],
      ["blog", "Acme/blog", ["other"]],
      ["shop", "/Users/me/scratch/shop", ["local-only"]],
    ]);
    // by task, the same repository and branch on two machines is one place
    const byTask = buildFleet(
      [
        session("here", { task: "t", repo: "/Users/me/shop", repository: "Acme/shop", branch: "main" }),
        session("cloud", { task: "t", repo: "/home/user/shop", repository: "Acme/shop", branch: "main" }),
      ],
      NOW,
      "task",
    );
    expect(byTask.groups[0]?.subgroups.map((b) => [b.name, b.count])).toEqual([["shop · main", 2]]);
  });

  it("leaves out sessions that finished long ago or never took a turn, but never one waiting or working", () => {
    const old = NOW - FLEET_RECENT_MS - 1;
    const fleet = buildFleet(
      [
        session("done-long-ago", { updated: old, status: "idle" }),
        session("never-took-a-turn", { turns: 0, status: "closed" }),
        session("still-waiting", { updated: old, status: "requires_action" }),
      ],
      NOW,
    );
    expect(fleet.groups.flatMap((g) => g.subgroups.flatMap((b) => ids(b.roots)))).toEqual(["still-waiting"]);
  });
});

describe("swarms", () => {
  const swarm = [
    session("lead", { repo: "/code/shop", branch: "main", task: "checkout", status: "running" }),
    session("worker-a", { repo: "/code/shop", branch: "wt/a", task: "checkout", parent: "lead", status: "idle" }),
    session("worker-b", {
      repo: "/code/shop",
      branch: "wt/b",
      task: "checkout",
      parent: "lead",
      status: "requires_action",
    }),
    session("helper", { repo: "/code/shop", branch: "wt/b", task: "checkout", parent: "worker-b", status: "running" }),
    session("solo", { repo: "/code/shop", branch: "main", status: "running" }),
    session("orphan", { repo: "/code/api", branch: "main", task: "search", parent: "gone", status: "running" }),
  ];

  it("hangs a session under the one that started it, wherever it runs, and counts the whole tree", () => {
    const fleet = buildFleet(swarm, NOW);
    const main = fleet.groups[0]?.subgroups[0];
    // the workers run on their own branches, but belong to the swarm their lead started on main
    expect(main?.name).toBe("main");
    expect(main?.roots.map(tree)).toEqual(["lead(worker-b(helper) worker-a)", "solo"]);
    expect(main?.count).toBe(5);
    expect(fleet.total).toBe(6);
    // a session whose parent is not on the fleet stands on its own
    expect(fleet.groups[1]?.subgroups[0]?.roots.map(tree)).toEqual(["orphan"]);
  });

  it("puts a swarm first when any session in it needs someone", () => {
    const fleet = buildFleet(
      [
        session("busy", { repo: "/r", branch: "a", status: "running" }),
        session("lead", { repo: "/r", branch: "b", status: "idle" }),
        session("child", { repo: "/r", branch: "b", parent: "lead", status: "requires_action" }),
      ],
      NOW,
    );
    expect(fleet.groups[0]?.subgroups.map((b) => b.name)).toEqual(["b", "a"]);
  });

  it("does not loop on sessions that name each other as parent", () => {
    const fleet = buildFleet([session("a", { parent: "b" }), session("b", { parent: "a" })], NOW);
    expect(fleet.total).toBe(2);
    // neither can hang under the other, so both stand alone
    expect(fleet.groups.flatMap((g) => g.subgroups.flatMap((b) => b.roots.map(tree))).sort()).toEqual(["a", "b"]);
  });

  it("groups by task instead, naming where each swarm runs", () => {
    const fleet = buildFleet(swarm, NOW, "task");
    expect(fleet.tasks).toBe(true);
    expect(fleet.groups.map((g) => g.name)).toEqual(["checkout", "No task", "search"]);
    expect(fleet.groups[0]?.subgroups.map((b) => b.name)).toEqual(["shop · main"]);
    expect(fleet.groups[0]?.subgroups[0]?.roots.map(tree)).toEqual(["lead(worker-b(helper) worker-a)"]);
  });

  it("lays the fleet out as frames holding trees, each parent above and between its children", () => {
    const scene = fleetScene(buildFleet(swarm, NOW));
    const at = (id: string) => scene.tiles.find((t) => t.id === id) as (typeof scene.tiles)[number];
    expect(scene.tiles).toHaveLength(6);
    expect(scene.frames.filter((f) => f.level === 0).map((f) => f.name)).toEqual(["shop", "api"]);
    // children sit one row below their parent, side by side
    expect(at("worker-b").y - at("lead").y).toBe(FLEET.tile.h + FLEET.gap.y);
    expect(at("worker-a").y).toBe(at("worker-b").y);
    expect(at("helper").y - at("worker-b").y).toBe(FLEET.tile.h + FLEET.gap.y);
    const mid = (id: string) => at(id).x + at(id).w / 2;
    expect(mid("lead")).toBeCloseTo((mid("worker-b") + mid("worker-a")) / 2);
    // no two tiles overlap, and every tile is inside its group's frame
    for (const a of scene.tiles)
      for (const b of scene.tiles)
        if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
    const shop = scene.frames[0] as (typeof scene.frames)[number];
    for (const id of ["lead", "worker-a", "worker-b", "helper", "solo"]) {
      expect(at(id).x).toBeGreaterThanOrEqual(shop.x);
      expect(at(id).x + at(id).w).toBeLessThanOrEqual(shop.x + shop.w);
      expect(at(id).y + at(id).h).toBeLessThanOrEqual(shop.y + shop.h);
    }
    // one edge per parent link, starting under the parent and ending on the child
    expect(scene.edges.map((e) => `${e.from}>${e.to}`).sort()).toEqual([
      "lead>worker-a",
      "lead>worker-b",
      "worker-b>helper",
    ]);
    const edge = scene.edges.find((e) => e.to === "helper");
    expect(edge?.d.startsWith(`M${mid("worker-b")},${at("worker-b").y + FLEET.tile.h}`)).toBe(true);
    expect(edge?.d.endsWith(`${mid("helper")},${at("helper").y}`)).toBe(true);
    // the area of active work leaves out the idle and covers the rest
    expect(scene.focus.x0).toBeGreaterThanOrEqual(scene.bounds.x0);
    expect(scene.focus.y1).toBeLessThanOrEqual(scene.bounds.y1);
  });

  it("puts the sessions one session started in rows, so a big swarm grows down as well as across", () => {
    const lead = session("lead", { repo: "/r", branch: "main", status: "running" });
    const kids = Array.from({ length: 7 }, (_, i) => session(`k${i}`, { repo: "/r", branch: "main", parent: "lead" }));
    const scene = fleetScene(buildFleet([lead, ...kids], NOW));
    const rowsOf = [...new Set(scene.tiles.filter((t) => t.id !== "lead").map((t) => t.y))].sort((a, b) => a - b);
    expect(rowsOf).toHaveLength(2);
    expect(scene.tiles.filter((t) => t.y === rowsOf[0])).toHaveLength(FLEET.fan);
    expect(scene.edges).toHaveLength(7);
    for (const a of scene.tiles)
      for (const b of scene.tiles)
        if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
  });

  it("stacks short groups beside a tall one instead of leaving the space under them empty", () => {
    const at = (repo: string, n: number) =>
      Array.from({ length: n }, (_, i) => session(`${repo}${i}`, { repo: `/code/${repo}`, branch: `b${i}` }));
    const s = fleetScene(buildFleet([...at("tall", 6), ...at("a", 2), ...at("b", 2)], NOW), 1);
    const [tall, a, b] = ["tall", "a", "b"].map((n) => s.frames.find((f) => f.level === 0 && f.name === n));
    if (!tall || !a || !b) throw new Error("a group is missing");
    // the two short ones share a column, one under the other, inside the tall one's height
    expect(a.x).toBe(b.x);
    expect(a.x).not.toBe(tall.x);
    expect(Math.max(a.y + a.h, b.y + b.h)).toBeLessThanOrEqual(tall.y + tall.h);
    // and none overlap
    expect(Math.abs(a.y - b.y)).toBeGreaterThan(Math.min(a.h, b.h));
  });

  it("wraps many sessions into rows, and the groups to the shape it is given", () => {
    const many = Array.from({ length: 70 }, (_, i) =>
      session(`s${i}`, { repo: `/code/r${i % 6}`, branch: `b${i % 3}`, status: i % 2 ? "running" : "idle" }),
    );
    const fleet = buildFleet(many, NOW);
    const shape = (aspect: number) => {
      const b = fleetScene(fleet, aspect).bounds;
      return (b.x1 - b.x0) / (b.y1 - b.y0);
    };
    expect(fleetScene(fleet).tiles).toHaveLength(70);
    // a wide screen gets a wide fleet, a tall one a tall fleet
    expect(shape(2.4)).toBeGreaterThan(shape(0.6));
    expect(shape(2.4)).toBeGreaterThan(1);
    expect(shape(0.6)).toBeLessThan(1.2);
    for (const f of fleetScene(fleet).frames.filter((x) => x.level === 1))
      expect(f.w).toBeLessThanOrEqual(FLEET.rowWidth + 400);
  });
});
