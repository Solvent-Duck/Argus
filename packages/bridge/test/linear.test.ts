import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { keysFrom, parseConfig } from "../src/config.ts";
import { filterFor, Linear, linearOf } from "../src/linear.ts";

const dir = (claude?: string) => {
  const d = mkdtempSync(join(tmpdir(), "argus-linear-"));
  if (claude !== undefined) writeFileSync(join(d, "CLAUDE.md"), claude);
  return d;
};
const issue = (n: number, type: string, blockers: number[] = []) => ({
  identifier: `SHOP-${n}`,
  title: `Ticket ${n}`,
  url: `https://linear.app/x/issue/SHOP-${n}`,
  branchName: `me/shop-${n}`,
  description: null,
  state: { name: type, type },
  assignee: null,
  cycle: { number: 14, name: null, isActive: true },
  inverseRelations: {
    nodes: [
      ...blockers.map((b) => ({ type: "blocks", issue: { identifier: `SHOP-${b}` } })),
      { type: "related", issue: { identifier: "SHOP-90" } },
    ],
  },
});
const data = {
  issues: {
    pageInfo: { hasNextPage: false },
    nodes: [issue(1, "completed"), issue(2, "started", [1]), issue(3, "canceled"), issue(4, "backlog")],
  },
};
const answering = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

describe("which tickets are a repository's", () => {
  it("takes the team and project from its CLAUDE.md", () => {
    expect(linearOf(dir("# Shop\n\n```\ntier: mvp\nlinear: shop / Web store\n```\n"))).toEqual({
      team: "SHOP",
      project: "Web store",
    });
    expect(linearOf(dir("linear: SHOP\nother: x"))).toEqual({ team: "SHOP", project: "" });
    expect(linearOf(dir("We use linear: it is good."))).toBeNull();
    expect(linearOf(dir())).toBeNull();
  });

  it("falls back on the tickets its branches name, and asks nothing where there are none", () => {
    expect(filterFor(null, [])).toBeNull();
    expect(filterFor(null, ["SHOP-2", "SHOP-5"])).toMatchObject({
      team: { key: { in: ["SHOP"] } },
      or: expect.arrayContaining([{ number: { in: [2, 5] } }]),
    });
    // another team's number is not one of this team's tickets
    expect(JSON.stringify(filterFor({ team: "SHOP", project: "Web" }, ["API-7"]))).not.toContain('"number"');
  });
});

describe("reading Linear", () => {
  it("turns issues into tickets, without the canceled ones, and asks once a minute", async () => {
    const ask = answering({ data });
    const linear = new Linear("key", "", ask);
    const repo = dir("linear: SHOP");
    const list = await linear.tickets(repo, [], 0);
    expect(list).toMatchObject({ source: "Linear", about: "Cycle 14", more: false });
    expect(list?.tickets.map((t) => [t.id, t.kind, t.blockedBy])).toEqual([
      ["SHOP-1", "done", []],
      ["SHOP-2", "doing", ["SHOP-1"]],
      ["SHOP-4", "todo", []],
    ]);
    await linear.tickets(repo, [], 59_000);
    expect(ask).toHaveBeenCalledTimes(1);
    await linear.tickets(repo, [], 61_000);
    expect(ask).toHaveBeenCalledTimes(2);
    const [url, init] = ask.mock.calls[0] ?? [];
    expect(url).toBe("https://api.linear.app/graphql");
    expect(new Headers(init?.headers).get("authorization")).toBe("key");
    // the question carries no folder
    expect(String(init?.body)).not.toContain(repo);
  });

  it("says what is wrong instead of failing", async () => {
    const repo = dir("linear: SHOP");
    const note = async (l: Linear) => (await l.tickets(repo, []))?.note;
    expect(await note(new Linear("", "", answering({})))).toContain("LINEAR_API_KEY");
    expect(await note(new Linear("bad", "", answering({}, 401)))).toContain("not accepted");
    expect(await note(new Linear("key", "", answering({ errors: [{ message: "Too complex" }] }, 400)))).toContain(
      "Too complex",
    );
  });

  it("asks nothing for a repository with no ticket in sight, or a branch that only looks like one without a key", async () => {
    const ask = answering({ data });
    expect(await new Linear("key", "", ask).tickets(dir(), ["feat/totals"])).toBeNull();
    expect(await new Linear("", "", ask).tickets(dir(), ["phase-5"])).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("the key", () => {
  it("is the only thing taken from .env, and is not used by a fake bridge", () => {
    const file = join(dir(), ".env");
    writeFileSync(file, "ANTHROPIC_API_KEY=a\nLINEAR_API_KEY=b\n");
    expect(keysFrom(file)).toEqual({ LINEAR_API_KEY: "b" });
    expect(keysFrom(`${file}.none`)).toEqual({});
    expect(parseConfig([], { LINEAR_API_KEY: "b" })).toMatchObject({ linearKey: "b", linearFile: "" });
    expect(parseConfig(["--fake"], { LINEAR_API_KEY: "b" }).linearKey).toBe("");
  });
});
