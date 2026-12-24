import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  agentRows,
  type FleetSession,
  type RepoGroup,
  type RepoHistory,
  type SessionTrail,
  type TrailStep,
  trailOf,
} from "../src/index.ts";

const START = Date.parse("2026-12-22T10:00:00Z");
let n = 0;
/** A finished call, as the events of a recording. */
const call = (name: string, input: Record<string, unknown>, out = "ok"): AgentEvent[] => {
  const id = `t${++n}`;
  const at = n * 1000;
  return [
    { type: "assistant", _t: at, message: { content: [{ type: "tool_use", id, name, input }] } },
    { type: "user", _t: at + 500, message: { content: [{ type: "tool_result", tool_use_id: id, content: out }] } },
  ] as unknown as AgentEvent[];
};
const bash = (command: string, out?: string) => call("Bash", { command }, out);
const session = (...calls: AgentEvent[][]): AgentEvent[] =>
  [
    { type: "argus", subtype: "header", v: 2, created: new Date(START).toISOString(), _t: 0 },
    { type: "argus", subtype: "turn", text: "Go", _t: 0 },
    ...calls.flat(),
  ] as unknown as AgentEvent[];

describe("a session's trail", () => {
  it("puts each step behind the commit it led to, and the rest after the last one", () => {
    const t = trailOf(
      session(
        call("Read", { file_path: "/shop/cart.ts" }, "text"),
        bash("npm test"),
        bash('git commit -m "Add totals"'),
        bash("npm run lint"),
      ),
    );
    expect(t.sources.map((s) => [s.kind, s.label])).toEqual([["source", expect.stringContaining("cart.ts")]]);
    expect(t.commits.map((c) => [c.subject, c.steps.length])).toEqual([["Add totals", 2]]);
    expect(t.commits[0]?.t).toBeGreaterThan(START);
    expect(t.since.steps).toHaveLength(1);
    expect(t.pr).toBeUndefined();
  });

  it("knows the pull request it opened, and that it merged it", () => {
    const opened = bash("gh pr create --fill", "https://github.com/me/shop/pull/12");
    expect(trailOf(session(opened)).pr).toMatchObject({ number: 12, merged: false, url: expect.stringMatching(/12$/) });
    expect(trailOf(session(opened, bash("gh pr merge 12 --merge"))).pr).toMatchObject({
      number: 12,
      merged: true,
      url: expect.stringMatching(/12$/),
    });
  });
});

describe("how a turn came out", () => {
  const ends = (over: Record<string, unknown>) => [{ type: "result", _t: 9e6, ...over }] as unknown as AgentEvent[];
  const asks = [{ type: "argus", subtype: "turn", text: "And?", _t: 9.1e6 }] as unknown as AgentEvent[];

  it("is what the agent answered, or why it failed", () => {
    expect(trailOf(session(ends({ subtype: "success", result: "**Done.** All green." }))).outcome).toEqual({
      failed: false,
      text: "**Done.** All green.",
    });
    const failed = ends({ subtype: "error_during_execution", is_error: true, result: "Cursor is not signed in." });
    expect(trailOf(session(failed)).outcome).toEqual({ failed: true, text: "Cursor is not signed in." });
    expect(trailOf(session(ends({ is_error: true }))).outcome?.text).toBe("The run ended with an error.");
  });

  it("is nothing while a turn runs, nor when one ended without a word", () => {
    expect(trailOf(session()).outcome).toBeUndefined();
    expect(trailOf(session(ends({ subtype: "success", result: "" }))).outcome).toBeUndefined();
    expect(trailOf(session(ends({ result: "Yes" }), asks)).outcome).toBeUndefined();
    expect(trailOf(session(ends({ result: "Yes" }), asks, ends({ result: "No" }))).outcome?.text).toBe("No");
  });
});

const steps = (count: number, kind: TrailStep["kind"] = "step"): TrailStep[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${kind}${i}`, kind, label: `${kind} ${i}`, status: "done" }));
const work = (count: number) => ({ steps: steps(count), added: 0, removed: 0 });
const trail = (over: Partial<SessionTrail> = {}): SessionTrail => ({
  sources: steps(3, "source"),
  commits: [],
  since: work(0),
  ...over,
});
const group = (count: number): RepoGroup => ({
  key: "shop",
  name: "shop",
  detail: "",
  sessions: Array.from(
    { length: count },
    (_, i) =>
      ({ session: { id: `s${i}`, branch: "pay" }, attention: "active", children: [] }) as unknown as FleetSession,
  ),
});
const rows = (g: RepoGroup, t: SessionTrail, open: string[] = [], history: RepoHistory | null = null, aspect = 1.6) =>
  agentRows(g, new Map(g.sessions.map((f) => [f.session.id, t])), history, {
    open: new Set(open),
    aspect,
  });
const commits = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ ...work(2), subject: `Commit ${i}`, t: START }));

describe("agent rows", () => {
  it("reads left to right: sources, commits, what came since, pull request", () => {
    const [row] = rows(
      group(1),
      trail({ commits: commits(2), since: work(1), pr: { step: "x", merged: false, number: 4 } }),
    ).rows;
    expect(row?.boxes.map((b) => [b.kind, b.label])).toEqual([
      ["sources", "Sources"],
      ["commit", "Commit 0"],
      ["commit", "Commit 1"],
      ["since", "Since then"],
      ["pr", "Pull request 4"],
    ]);
    const xs = row?.boxes.map((b) => b.x) ?? [];
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
  });

  it("ends with the outcome, which opens into all of its text and makes room for it", () => {
    const g = group(3);
    const text = `## Findings\n\n${"A line of the answer that says something. ".repeat(60)}`;
    const t = trail({ outcome: { failed: false, text }, pr: { step: "x", merged: false, number: 4 } });
    const closed = rows(g, t, [], null, 0.6);
    const box = closed.rows[0]?.boxes.at(-1);
    expect(box).toMatchObject({ kind: "answered", label: "Findings", detail: "Answer", open: false });
    expect(box?.text).toBeUndefined();
    const open = rows(g, t, [box?.toggle ?? ""], null, 0.6);
    const shown = open.rows[0]?.boxes.at(-1)?.text;
    expect(shown).toMatchObject({ body: text, scrolls: true });
    expect(open.rows[1]?.y).toBeGreaterThan((shown?.y ?? 0) + (shown?.h ?? 0));
    expect(open.rows[1]?.x).toBe(closed.rows[1]?.x);

    const [row] = rows(group(1), trail({ sources: [], outcome: { failed: true, text: "1. `cursor` stopped" } })).rows;
    expect(row?.boxes.map((b) => [b.kind, b.label, b.detail])).toEqual([["failed", "cursor stopped", "Failed"]]);
  });

  it("puts four agents two by two, and never overlaps them", () => {
    const { rows: r } = rows(group(4), trail());
    expect(new Set(r.map((x) => x.x)).size).toBe(2);
    expect(new Set(r.map((x) => x.y)).size).toBe(2);
    expect(r[1]?.x).toBeGreaterThanOrEqual((r[0]?.x ?? 0) + (r[0]?.w ?? 0));
    // rows too long to read two at once go one under the other
    const long = rows(group(4), trail({ commits: commits(9), since: work(1) })).rows;
    expect(new Set(long.map((x) => x.x)).size).toBe(1);
    // and so do any on a screen that is taller than it is wide
    expect(new Set(rows(group(4), trail(), [], null, 0.6).rows.map((x) => x.x)).size).toBe(1);
  });

  it("lists many sources in two columns, and moves nothing that comes before them", () => {
    const g = group(4);
    const t = trail({ sources: steps(12, "source"), since: work(1) });
    const closed = rows(g, t);
    const key = closed.rows[1]?.boxes[0]?.toggle ?? "";
    const open = rows(g, t, [key]);
    const box = open.rows[1]?.boxes[0];
    expect(box?.items).toHaveLength(12);
    expect(new Set(box?.items.map((i) => i.x)).size).toBe(2);
    expect([open.rows[0]?.x, open.rows[1]?.x, open.rows[1]?.y]).toEqual([
      closed.rows[0]?.x,
      closed.rows[1]?.x,
      closed.rows[1]?.y,
    ]);
    // what comes after makes room
    expect(open.rows[1]?.boxes[1]?.x).toBeGreaterThan(Math.max(...(box?.items.map((i) => i.x + i.w) ?? [])) - 1);
    expect(open.rows[3]?.y).toBeGreaterThan(closed.rows[3]?.y ?? 0);
    expect(open.rows[2]?.y).toBe(closed.rows[2]?.y);
  });

  it("folds early commits and extra agents, and says how many", () => {
    const g = group(10);
    const t = trail({ commits: commits(6) });
    const closed = rows(g, t);
    expect(closed).toMatchObject({ more: 2 });
    expect(closed.rows).toHaveLength(8);
    const early = closed.rows[0]?.boxes[1];
    expect(early).toMatchObject({ kind: "earlier", label: "5 earlier commits", detail: "10 steps" });
    const open = rows(g, t, [closed.toggle, early?.toggle ?? ""]);
    expect(open.more).toBe(0);
    expect(open.rows[0]?.boxes.filter((b) => b.kind === "commit")).toHaveLength(6);
  });

  it("finds a commit in the history, and the merge that took in the agent's branch", () => {
    const c = (sha: string, subject: string) => ({ sha, subject, parents: [], t: START, author: "Test" });
    const history: RepoHistory = {
      repo: "/shop",
      trunk: "main",
      tip: "b",
      branches: [],
      commits: [c("b", "Merge pull request #7 from me/pay"), c("a", "Commit 0")],
    };
    const [row] = rows(group(1), trail({ commits: commits(1) }), [], history).rows;
    expect(row?.boxes[1]?.commit?.sha).toBe("a");
    expect(row?.boxes[2]).toMatchObject({ label: "Pull request 7", detail: "Merged", commit: { sha: "b" } });
    // on that branch without a commit of its own, it had no part in it
    expect(rows(group(1), trail(), [], history).rows[0]?.boxes.map((b) => b.kind)).toEqual(["sources"]);
  });

  it("holds a place for an agent still being read", () => {
    const g = group(1);
    const r = agentRows(g, new Map(), null, { open: new Set(), aspect: 1 });
    expect(r.rows[0]).toMatchObject({ loading: true, boxes: [] });
  });
});
