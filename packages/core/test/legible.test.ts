import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  buildFleet,
  cardsOf,
  type GitCommit,
  Legible,
  repoGroups,
  type SessionSummary,
  type TicketList,
  type World,
} from "../src/index.ts";
import { sampleRun } from "./fixture.ts";

const NOW = 1_000_000_000;
const commit = (sha: string, subject: string, parents: string[], n: number): GitCommit => ({
  sha: sha.padEnd(40, "0"),
  parents: parents.map((p) => p.padEnd(40, "0")),
  author: "Ana",
  t: NOW - n * 60_000,
  subject,
});
const run = sampleRun();
const waits = [
  { type: "system", subtype: "init", _t: 0 },
  { type: "argus", subtype: "turn", text: "Backfill totals", _t: 1 },
  {
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id: "toolu_01SQL", name: "Bash", input: { command: "psql -c backfill" } }],
    },
    _t: 2,
  },
] as unknown as AgentEvent[];
const session = (id: string, over: Partial<SessionSummary> = {}) =>
  ({
    id,
    title: id,
    repo: "/w/shop",
    branch: "main",
    updated: NOW,
    turns: 1,
    ...over,
  }) as SessionSummary;

function world(over: Partial<World> = {}): World {
  const list = [
    session("sess-0000-aaaaaaaa", {
      title: "Oil outlook",
      branch: "pay",
      docs: [{ file: "docs/plan.md", act: "write", call: "x", t: NOW - 60_000 }],
    }),
    session("sess-0000-bbbbbbbb", {
      title: "Backfill totals",
      origin: "external",
      status: "requires_action",
      asks: "Asks before: psql -c backfill",
      commits: ["Split wallet"],
    }),
    session("sess-0000-cccccccc", { title: "Elsewhere", repo: "/other/shop" }),
  ];
  const tickets: TicketList = {
    source: "Linear",
    about: "Sprint 1",
    more: false,
    tickets: ["SHOP-1", "SHOP-2"].map((id, i) => ({
      id,
      title: i ? "Refunds" : "Wallet",
      url: "",
      state: "Todo",
      kind: "todo",
      blockedBy: i ? ["SHOP-1"] : [],
      description: i ? "Back to the same card" : "",
      ...(i ? {} : { branch: "pay" }),
    })),
  };
  const events = (id: string) => (id.endsWith("a") ? run : id.endsWith("b") ? waits : []);
  return {
    now: NOW,
    groups: repoGroups(buildFleet(list, NOW)),
    history: async (g) =>
      g.path === "/w/shop"
        ? {
            repo: "/w/shop",
            trunk: "main",
            tip: "aaaa1".padEnd(40, "0"),
            branches: [{ name: "pay", sha: "bbbb2".padEnd(40, "0"), t: NOW }],
            commits: [commit("bbbb2", "Split wallet", ["aaaa1"], 1), commit("aaaa1", "Start", [], 2)],
          }
        : null,
    tickets: async (g) => (g.path === "/w/shop" ? tickets : null),
    commit: async (_g, sha) =>
      sha.startsWith("bbbb2")
        ? {
            ...commit("bbbb2", "Split wallet", ["aaaa1"], 1),
            body: "Why it was split",
            files: [{ file: "pay.ts", added: 1, removed: 0, lines: ["+const wallet = 1"] }],
          }
        : null,
    events,
    mentions: async (id, text) => JSON.stringify(events(id)).toLowerCase().includes(text.toLowerCase()),
    ...over,
  } as World;
}
const paths = (text: string) => [...text.matchAll(/^\s*((?:repo|agent)\/\S+) {2}/gm)].map((m) => m[1] as string);

describe("addresses", () => {
  const { at } = new Legible(world());
  it("reads back everything it writes, short or in full", () => {
    const repo = "/w/shop";
    for (const p of [
      {},
      { repo },
      { repo, branch: "me/feat/x" },
      { repo, sha: "b".repeat(40) },
      { repo, ticket: "SHOP-2" },
      { repo, file: "docs/the plan.md" },
      { session: "sess-0000-aaaaaaaa" },
      { session: "sess-0000-aaaaaaaa", card: "dev~s:https://a.b/c_(d)?q=%20" },
      { session: "sess-0000-aaaaaaaa", card: "a:Oil stays high" },
    ]) {
      expect(at.write(p)).not.toMatch(/[\s()]/);
      expect(at.read(at.write(p))).toEqual(p);
    }
    expect(at.write({ session: "sess-0000-aaaaaaaa" }, true)).toBe("agent/aaaaaaaa");
    expect(at.read("agent/aaaaaaaa")).toEqual({ session: "sess-0000-aaaaaaaa" });
  });
  it("tells repositories of the same name apart, and knows no place that is not there", () => {
    expect(at.write({ repo: "/w/shop" })).not.toBe(at.write({ repo: "/other/shop" }));
    for (const p of ["repo/nope", "agent/nope", "somewhere", "repo/w~shop/commit/zz"]) expect(at.read(p)).toBeNull();
  });
});

describe("the canvas as text", () => {
  it("reaches everything from the top, a look at a time", async () => {
    const c = new Legible(world());
    const seen = new Set<string>();
    const queue = ["all"];
    for (let at = queue.shift(); at; at = queue.shift()) {
      for (let page = 1, more = true; more; page++) {
        const text = await c.look(at, page);
        expect(text).not.toContain("Nothing is at");
        for (const p of paths(text)) if (!seen.has(p)) queue.push(p) && seen.add(p);
        more = text.includes(`(page ${page} of`) && !text.includes(`(page ${page} of ${page};`);
      }
    }
    const kinds = ["/branch/pay", "/commit/bbbb200", "/ticket/SHOP-2", "/file/docs/plan.md"];
    for (const k of kinds) expect([...seen].some((p) => p.endsWith(k))).toBe(true);
    // every card of the run
    expect([...seen].filter((p) => p.startsWith("agent/aaaaaaaa/"))).toHaveLength(cardsOf(run).length);
  }, 20_000);

  it("says who waits and at what, and what is on what", async () => {
    const c = new Legible(world());
    const all = await c.look("all");
    expect(all).toMatch(
      /Waiting for someone:\nagent\/bbbbbbbb {2}AGENT WAITING "Backfill totals"; Asks before: psql -c backfill/,
    );
    expect(all).toContain("runs outside Argus");
    expect(await c.look("repo/w~shop/ticket/shop-1")).toContain("on it: agent/aaaaaaaa");
    expect(await c.look("repo/w~shop/file/docs/plan.md")).toContain("agent/aaaaaaaa");
    const commit = await c.look("repo/w~shop/commit/bbbb2");
    expect(commit).toContain("made by agent/bbbbbbbb");
    expect(commit).toContain("Why it was split");
    expect(commit).toContain("+const wallet = 1");
  });

  it("shows a card in full: its call, its result and what it leads to", async () => {
    const c = new Legible(world());
    const text = await c.look("agent/bbbbbbbb");
    const card = paths(text).find((p) => p.includes("w:") || p.endsWith("01SQL")) as string;
    expect(await c.look(card)).toContain('"command": "psql -c backfill"');
  });

  it("finds by words, then inside what agents did", async () => {
    const c = new Legible(world());
    expect(await c.find("waiting backfill")).toMatch(/^agent\/bbbbbbbb/m);
    expect(await c.find("psql -c backfill")).toMatch(/In agent\/bbbbbbbb[\s\S]*psql -c backfill/);
    expect(await c.find("refunds", "agent/bbbbbbbb")).toContain("Nothing has");
    expect(await c.find("nowhere at all")).toContain("Nothing has");
  });

  it("says what is in front of the person, and skips what is not on the canvas", async () => {
    const c = new Legible(world());
    const text = await c.view({ at: "all", looked: "agent/sess-0000-aaaaaaaa", seen: ["repo/w~shop", "agent/gone"] });
    expect(text).toContain("Open beside it: agent/aaaaaaaa");
    expect(text).toContain("REPOSITORY shop");
    expect(text).not.toContain("gone");
  });
});
