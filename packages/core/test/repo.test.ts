import { describe, expect, it } from "vitest";
import {
  buildFleet,
  crewOf,
  FILE,
  type GitCommit,
  type RepoHistory,
  type RepoTree,
  repoGroups,
  repoScene,
  repoTree,
  type SessionSummary,
} from "../src/index.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const session = (id: string, branch: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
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
  repo: "/code/shop",
  branch,
  status: "running",
  ...over,
});
const group = (...list: SessionSummary[]) => {
  const [g] = repoGroups(buildFleet(list, NOW));
  if (!g) throw new Error("no group");
  return g;
};

/** Commits written oldest first as `sha: parents`, an hour apart, the last one an hour ago. */
function history(log: string, tip: string, branches: Record<string, string> = {}): RepoHistory {
  const lines = log.trim().split(/\s*;\s*/);
  const commits = lines.map((l, i): GitCommit => {
    const [sha = "", parents = ""] = l.split(":");
    const ps = parents.trim().split(" ").filter(Boolean);
    const subject = ps.length > 1 ? `Merge pull request #1 from me/was-${ps[1]}` : `Commit ${sha}`;
    return { sha, parents: ps, t: NOW - (lines.length - i) * HOUR, author: "Test", subject };
  });
  const t = (sha: string) => commits.find((c) => c.sha === sha)?.t ?? 0;
  return {
    repo: "/code/shop",
    trunk: "main",
    tip,
    branches: Object.entries(branches).map(([name, sha]) => ({ name, sha, t: t(sha) })),
    commits: commits.reverse(),
  };
}
const dot = (t: RepoTree, sha: string) => {
  const d = t.dots.find((x) => x.id === sha);
  if (!d) throw new Error(`no ${sha}`);
  return d;
};
const branchOf = (t: RepoTree, sha: string) => t.lines.find((l) => l.id === dot(t, sha).line)?.branch;

describe("repository trees", () => {
  it("puts every session under its repository, however it was started, the most urgent repository first", () => {
    const fleet = buildFleet(
      [
        session("lead", "main"),
        session("kid", "pay", { parent: "lead" }),
        session("stuck", "main", { repo: "/code/api", status: "requires_action" }),
        session("far", "main", { repo: "/srv/shop", repository: "Me/Shop", host: "box" }),
      ],
      NOW,
    );
    const groups = repoGroups(fleet);
    expect(groups.map((g) => [g.name, g.sessions.length])).toEqual([
      ["api", 1],
      ["shop", 2],
      ["Shop", 1],
    ]);
    // another machine's folder is not one to read history from
    expect(groups.map((g) => g.path)).toEqual(["/code/api", "/code/shop", undefined]);
  });

  it("draws a branch from the commit it left to its sessions, each commit after its parents", () => {
    const h = history("a:; b:a; p:b; q:p; c:b", "c", { pay: "q" });
    const t = repoTree(group(session("s", "pay")), h, { now: NOW });
    expect(["b", "c"].map((s) => branchOf(t, s))).toEqual(["main", "main"]);
    expect(["p", "q"].map((s) => branchOf(t, s))).toEqual(["pay", "pay"]);
    expect(dot(t, "p").x).toBeGreaterThan(dot(t, "b").x);
    expect(dot(t, "q").x).toBeGreaterThan(dot(t, "p").x);
    expect(dot(t, "q").y).toBeGreaterThan(dot(t, "b").y);
    // the ends line up, right of every commit, and carry the sessions
    expect(new Set(t.heads.map((e) => e.x)).size).toBe(1);
    expect(t.heads[0]?.x).toBeGreaterThan(Math.max(...t.dots.map((d) => d.x)));
    expect(t.heads.map((e) => [e.branch, e.tone, e.sessions.length])).toEqual([
      ["main", "quiet", 0],
      ["pay", "active", 1],
    ]);
  });

  it("leaves a branch its commits when another was cut from it", () => {
    const h = history("a:; p:a; q:p; w:q", "a", { pay: "q", wallet: "w" });
    const t = repoTree(group(session("s", "wallet"), session("r", "pay")), h, { now: NOW });
    expect(["p", "q", "w"].map((s) => branchOf(t, s))).toEqual(["pay", "pay", "wallet"]);
  });

  it("brings a merged branch back into the trunk, in grey, named by its merge when the branch is gone", () => {
    const h = history("a:; x:a; m:a x; c:m", "c");
    const t = repoTree(group(session("s", "main")), h, { now: NOW });
    expect(branchOf(t, "x")).toBe("was-x");
    expect(dot(t, "x").tone).toBe("merged");
    expect(dot(t, "m").x).toBeGreaterThan(dot(t, "x").x);
    expect(t.names.map((n) => n.branch)).toEqual(["was-x"]);
    expect(t.heads.map((e) => e.branch)).toEqual(["main"]);
  });

  it("keeps a merged branch's line going while someone is on it", () => {
    const h = history("a:; x:a; m:a x", "m", { pay: "x" });
    const t = repoTree(group(session("s", "pay", { status: "requires_action" })), h, { now: NOW });
    const line = t.lines.find((l) => l.branch === "pay");
    expect(line).toMatchObject({ tone: "input", rest: expect.any(String) });
    expect(t.heads.find((e) => e.branch === "pay")?.sessions).toHaveLength(1);
  });

  it("folds older commits into one dot that opens in place and closes again", () => {
    const h = history("a:; p:a; q:p; r:q; s:r; t:s", "a", { pay: "t" });
    const g = group(session("s", "pay"));
    const closed = repoTree(g, h, { now: NOW });
    const fold = closed.dots.find((d) => d.toggle);
    expect(fold?.label).toBe("3 more");
    const open = repoTree(g, h, { now: NOW, open: new Set([fold?.toggle ?? ""]) });
    expect(open.dots.filter((d) => d.commit)).toHaveLength(6);
    expect(open.dots.find((d) => d.toggle)).toMatchObject({ label: "Fewer", toggle: fold?.toggle });
    // alone there is room for all of them
    expect(repoTree(g, h, { now: NOW, alone: true }).dots.every((d) => d.commit)).toBe(true);
  });

  it("draws a commit that is asked for however old it is, the ones around it still folded", () => {
    const log = Array.from({ length: 20 }, (_, i) => `c${i}:${i ? ` c${i - 1}` : ""}`).join(";");
    const at = (show: string[]) => repoTree(group(session("a", "main")), history(log, "c19"), { now: NOW, show });
    expect(at([]).dots.some((d) => d.id === "c3")).toBe(false);
    const t = at(["c3"]);
    expect(dot(t, "c3").commit?.sha).toBe("c3");
    expect(t.dots.filter((d) => d.toggle)).toHaveLength(1);
  });

  it("says how many branches and sessions it left out, and brings them in", () => {
    const h = history("a:; b1:a; b2:a; b3:a; b4:a; b5:a", "a", { b1: "b1", b2: "b2", b3: "b3", b4: "b4", b5: "b5" });
    const g = group(...["1", "2", "3", "4", "5"].map((n) => session(n, "main")));
    const t = repoTree(g, h, { now: NOW });
    expect(t.hidden).toBe(2);
    expect(t.heads[0]).toMatchObject({ branch: "main", more: 2 });
    const all = repoTree(g, h, { now: NOW, open: new Set([t.toggle, t.heads[0]?.toggle ?? ""]) });
    expect(all.hidden).toBe(0);
    expect(all.heads).toHaveLength(6);
    expect(all.heads[0]).toMatchObject({ more: 0 });
    // a branch untouched for weeks is left out however few there are
    expect(repoTree(g, h, { now: NOW + 30 * 24 * HOUR }).hidden).toBe(5);
  });

  it("in a crowd draws everyone who waits, the busiest branches, and what is asked for, and folds the rest", () => {
    const n = 40;
    const on = (i: number) => (i === 30 || i === 35 ? "requires_action" : i % 2 ? "running" : "idle");
    const g = group(...Array.from({ length: n }, (_, i) => session(`s${i}`, `b${i}`, { status: on(i) })));
    const h = history(
      `a:; ${Array.from({ length: n }, (_, i) => `t${i}:a`).join("; ")}`,
      "a",
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`b${i}`, `t${i}`])),
    );
    const t = repoTree(g, h, { now: NOW });
    const names = (x: RepoTree) => x.heads.map((e) => e.branch);
    expect(t.dense).toBe(true);
    expect(names(t)).toEqual(expect.arrayContaining(["b30", "b35"]));
    expect(t.heads).toHaveLength(7); // the trunk and six more
    expect(t.hidden).toBe(34);
    expect(t.rest).toMatch(/^34 more branches, \d+ working$/);
    // what is gone to is drawn without unfolding the others
    const asked = repoTree(g, h, { now: NOW, show: ["s2", "b4"] });
    expect(names(asked)).toEqual(expect.arrayContaining(["b2", "b4"]));
    expect(asked.hidden).toBe(32);
    expect(repoTree(g, h, { now: NOW, open: new Set([t.toggle]) }).hidden).toBe(0);
  });

  it("never folds a session that waits, however many are on its branch", () => {
    const g = group(...Array.from({ length: 9 }, (_, i) => session(`w${i}`, "main", { status: "requires_action" })));
    expect(repoTree(g, null, { now: NOW }).heads[0]).toMatchObject({ more: 0 });
  });

  it("draws branches from the sessions alone where there is no history", () => {
    const t = repoTree(group(session("s", "pay"), session("r", "")), null, { now: NOW });
    expect(t.dots).toEqual([]);
    expect(t.heads.map((e) => [e.branch, e.sessions.length])).toEqual([
      ["pay", 1],
      ["", 1],
    ]);
  });

  it("lays repositories side by side without overlap and frames the ones at work", () => {
    const fleet = buildFleet(
      ["a", "b", "c", "d"].map((r, i) => session(r, "main", { repo: `/${r}`, status: i ? "idle" : "running" })),
      NOW,
    );
    const scene = repoScene(
      repoGroups(fleet).map((g) => repoTree(g, null, { now: NOW })),
      2,
    );
    for (const p of scene.repos)
      for (const q of scene.repos)
        if (p !== q) expect(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y).toBe(true);
    expect(scene.focus.x1).toBeLessThanOrEqual(scene.bounds.x1);
    expect(scene.focus.y1 - scene.focus.y0).toBeLessThan(scene.bounds.y1 - scene.bounds.y0);
    expect(repoScene([]).bounds).toEqual({ x0: 0, y0: 0, x1: 0, y1: 0 });
  });
});

describe("the kinds of agent in a repository", () => {
  const kinds = (...list: SessionSummary[]) =>
    crewOf(group(...list).sessions).map((k) => [k.provider, k.attention, k.sessions.map((f) => f.session.id)]);

  it("puts whoever needs someone or is working first, then the most numerous, and takes no name for Claude", () => {
    expect(
      kinds(
        session("a", "main", { status: "idle" }),
        session("b", "main", { status: "idle" }),
        session("c", "main", { status: "idle", provider: "cursor" }),
        session("d", "main", { provider: "codex", status: "idle" }),
        session("e", "fix", { provider: "codex", status: "requires_action" }),
        session("f", "fix", { provider: "gemini" }),
      ),
    ).toEqual([
      ["codex", "input", ["e", "d"]],
      ["gemini", "active", ["f"]],
      ["claude", "idle", ["a", "b"]],
      ["cursor", "idle", ["c"]],
    ]);
  });

  it("counts a session with a mixed team under each of its kinds", () => {
    expect(kinds(session("team", "main", { providers: ["claude", "cursor"] }), session("solo", "main"))).toEqual([
      ["claude", "active", ["team", "solo"]],
      ["cursor", "active", ["team"]],
    ]);
  });
});

describe("files in a repository", () => {
  const doc = (file: string, ago: number, act: "read" | "write" = "write") => ({ file, act, call: file, t: NOW - ago });
  const files = (docs: ReturnType<typeof doc>[], alone = false, show: string[] = []) =>
    repoTree(group(session("a", "main", { docs })), null, { now: NOW, open: new Set(), alone, show }).files;

  it("draws what agents wrote and the documents they read, the one in hand first", () => {
    const got = files([
      doc("src/a.ts", HOUR, "read"),
      doc("src/b.ts", 2 * HOUR),
      doc("docs/old.md", HOUR, "read"),
      doc("plan.md", 1000),
    ]);
    expect(got.map((f) => f.path)).toEqual(["plan.md", "docs/old.md", "src/b.ts"]);
    expect(got.map((f) => f.now)).toEqual([true, false, false]);
  });

  it("keeps them inside the outline, apart from each other, and folds the rest", () => {
    const many = Array.from({ length: 20 }, (_, i) => doc(`d${i}.md`, HOUR + i));
    const t = repoTree(group(session("a", "main", { docs: many })), null, { now: NOW, open: new Set(), alone: true });
    expect(t.files).toHaveLength(12);
    expect(t.moreFiles.n).toBe(8);
    expect(new Set(t.files.map((f) => `${f.x},${f.y}`)).size).toBe(12);
    for (const f of t.files) {
      expect(f.x + FILE.w).toBeLessThanOrEqual(t.w);
      expect(f.y + FILE.h).toBeLessThanOrEqual(t.h);
    }
    // one that is asked for is drawn, however old
    expect(files(many, true, ["d19.md"]).map((f) => f.path)).toContain("d19.md");
  });
});

it("folds branches merged long ago, and brings them back when asked", () => {
  const n = 6;
  const log = ["m0", ...Array.from({ length: n }, (_, i) => `b${i + 1}: m${i}; m${i + 1}: m${i} b${i + 1}`)].join("; ");
  const tree = (over: { open?: ReadonlySet<string>; alone?: boolean }) =>
    repoTree(group(session("a", "main")), history(log, `m${n}`), { now: NOW, open: new Set(), alone: true, ...over });
  const t = tree({});
  expect(t.names).toHaveLength(3);
  expect(t.hidden).toBe(3);
  const all = tree({ open: new Set([t.toggle]) });
  expect(all.names).toHaveLength(n);
  expect(all.hidden).toBe(0);
  expect(tree({ alone: false }).hidden).toBe(0);
});
