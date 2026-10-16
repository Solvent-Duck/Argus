import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  buildScene,
  CLAIM_TOOL,
  describeResult,
  describeTool,
  FIGURE_TOOL,
  findEntry,
  freshState,
  getPath,
  mergeToolkits,
  parseToolkit,
  renderTemplate,
  type ToolkitEntry,
  uncoveredTools,
} from "../src/index.ts";
import { loadSession } from "./fixture.ts";

const LINEAR: ToolkitEntry = {
  match: "mcp__linear__*",
  kind: "effect",
  icon: "ticket",
  label: "Linear · {input.title}",
  summary: "{result.identifier} {result.state}",
  links: { urls: ["result.url"], files: [] },
};

describe("toolkit schema", () => {
  it("accepts a well-formed entry", () => {
    const r = parseToolkit([LINEAR, { match: "skill:pdf", kind: "integration", icon: "doc" }]);
    expect(r.ok).toBe(true);
  });

  it("rejects unknown icons, kinds and keys, with paths the agent can fix", () => {
    const r = parseToolkit([
      { match: "mcp__x__*", kind: "question" },
      { match: "mcp__y__*", kind: "integration", icon: "rocket" },
      { match: "mcp__z__*", kind: "integration", code: "alert(1)" },
    ]);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/^0\.kind/m);
    expect(r.error).toMatch(/^1\.icon/m);
    expect(r.error).toMatch(/code/);
  });

  it("rejects placeholders that are not input or result paths, and oversized templates", () => {
    expect(parseToolkit([{ match: "a", kind: "meta", label: "{constructor.name}" }]).ok).toBe(false);
    expect(parseToolkit([{ match: "a", kind: "meta", label: "{input.x}".repeat(30) }]).ok).toBe(false);
    expect(parseToolkit([{ match: "a b", kind: "meta" }]).ok).toBe(false);
    expect(parseToolkit([{ match: "a", kind: "meta", links: { urls: ["process.env"] } }]).ok).toBe(false);
  });
});

describe("toolkit matching and templates", () => {
  it("prefers an exact match, then the longest glob", () => {
    const entries: ToolkitEntry[] = [
      { match: "mcp__*", kind: "integration" },
      { match: "mcp__linear__*", kind: "effect" },
      { match: "mcp__linear__get_issue", kind: "resource" },
    ];
    expect(findEntry(entries, "mcp__linear__get_issue")?.kind).toBe("resource");
    expect(findEntry(entries, "mcp__linear__create_issue")?.kind).toBe("effect");
    expect(findEntry(entries, "mcp__notion__search")?.kind).toBe("integration");
    expect(findEntry(entries, "WebSearch")).toBeUndefined();
  });

  it("merges later toolkits over earlier ones by match", () => {
    const m = mergeToolkits([LINEAR, { match: "a", kind: "meta" }], [{ ...LINEAR, icon: "chat" }]);
    expect(m).toHaveLength(2);
    expect(m[0]?.icon).toBe("chat");
  });

  it("reads paths and renders templates over input and result", () => {
    const root = { input: { title: "Fix login" }, result: { items: [{ url: "https://x.dev" }], n: 3 } };
    expect(getPath(root, "result.items[0].url")).toBe("https://x.dev");
    expect(getPath(root, "result.missing.deep")).toBeUndefined();
    expect(renderTemplate("Linear · {input.title}", root)).toBe("Linear · Fix login");
    expect(renderTemplate("{result.n} · {result.items}", root)).toBe("3 · 1 items");
    expect(renderTemplate("Linear · {input.nope}", root)).toBe("Linear");
  });

  it("lists MCP tools and skills nothing covers yet, ignoring Argus's own", () => {
    const caps = {
      tools: ["WebSearch", "mcp__linear__create_issue", "mcp__notion__search", "mcp__argus__present_bar"],
      skills: ["pdf", "argus:setup"],
    };
    expect(uncoveredTools(caps, [LINEAR])).toEqual(["mcp__notion__search", "skill:pdf"]);
  });
});

describe("registry resolution: built-in, toolkit, default", () => {
  it("keeps built-ins, uses the toolkit for MCP and skills, and falls back to the integration card", () => {
    const tk = [
      LINEAR,
      { match: "WebSearch", kind: "meta" } as ToolkitEntry,
      { match: "skill:pdf", kind: "integration", icon: "doc", label: "PDF tools" } as ToolkitEntry,
    ];
    expect(describeTool("WebSearch", { query: "q" }, tk).role).toBe("search");
    expect(describeTool("mcp__linear__create_issue", { title: "Fix login" }, tk)).toMatchObject({
      kind: "effect",
      icon: "ticket",
      label: "Linear · Fix login",
      server: "linear",
    });
    expect(describeTool("Skill", { skill: "pdf" }, tk)).toMatchObject({ kind: "integration", label: "PDF tools" });
    expect(describeTool("mcp__notion__search", { query: "x" }, tk)).toMatchObject({
      kind: "integration",
      label: "search",
    });
  });

  it("summarizes results from structured output or JSON text, and collects links", () => {
    const r = describeResult(
      "mcp__linear__create_issue",
      { title: "Fix" },
      {
        text: '{"identifier":"ENG-12","state":"Todo","url":"https://linear.app/i/ENG-12"}',
        structured: undefined,
        isError: false,
      },
      undefined,
      [LINEAR],
    );
    expect(r).toEqual({ summary: "ENG-12 Todo", urls: ["https://linear.app/i/ENG-12"] });
  });

  it("draws a gather-lane entry as a source that can be cited", () => {
    const tk: ToolkitEntry[] = [
      { match: "mcp__docs__fetch", kind: "resource", lane: "gather", links: { urls: ["input.url"], files: [] } },
    ];
    expect(describeTool("mcp__docs__fetch", { url: "https://docs.dev/a" }, tk)).toMatchObject({
      role: "read",
      target: "https://docs.dev/a",
    });
  });
});

const use = (id: string, name: string, input: Record<string, unknown>, t: number): AgentEvent => ({
  type: "assistant",
  message: { id: `m${id}`, content: [{ type: "tool_use", id, name, input }] },
  _t: t,
});
const result = (id: string, text: string, t: number): AgentEvent => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] },
  _t: t,
});

describe("adapter", () => {
  it("redraws calls already on the canvas when a toolkit arrives", () => {
    const S = freshState();
    apply(S, { type: "argus", subtype: "turn", turn: 1, text: "file it", _t: 0 });
    apply(S, use("t1", "mcp__linear__create_issue", { title: "Fix login" }, 10));
    apply(S, result("t1", '{"identifier":"ENG-12","state":"Todo","url":"https://linear.app/i/ENG-12"}', 20));
    const w = S.workById.get("w:t1");
    expect(w).toMatchObject({ kind: "integration", label: "create issue" });
    const rev = S.bandRev[1] ?? 0;

    apply(S, { type: "argus", subtype: "toolkit", entries: [LINEAR], _t: 30 });
    expect(w).toMatchObject({ kind: "effect", icon: "ticket", label: "Linear · Fix login", out: "ENG-12 Todo" });
    expect(w?.urls).toEqual(["https://linear.app/i/ENG-12"]);
    expect(S.bandRev[1]).toBeGreaterThan(rev);
    const node = buildScene(S, Number.POSITIVE_INFINITY).nodes.find((n) => n.id === "w:t1");
    expect(node).toMatchObject({ icon: "ticket", urls: ["https://linear.app/i/ENG-12"] });

    // a later call uses it straight away; clearing the toolkit restores the default look
    apply(S, { type: "argus", subtype: "toolkit", entries: [], _t: 40 });
    expect(w).toMatchObject({ kind: "integration", label: "create issue" });
    expect(w?.icon).toBeUndefined();
  });

  it("turns declare_claim and cite_figure calls into claims and figures, without call cards", () => {
    const S = freshState();
    apply(S, { type: "argus", subtype: "turn", turn: 1, text: "oil?", _t: 0 });
    apply(S, use("c1", CLAIM_TOOL, { claim: "Brent stays above $80" }, 10));
    apply(S, result("c1", "Claim noted.", 11));
    apply(S, use("f1", FIGURE_TOOL, { label: "Q4 Brent", value: "$85/b", ref: "https://eia.gov/steo" }, 20));
    expect(S.axes.map((a) => a.text)).toEqual(["Brent stays above $80"]);
    expect(S.figures).toMatchObject([{ label: "Q4 Brent", value: "$85/b", ref: "https://eia.gov/steo" }]);
    expect(S.work).toHaveLength(0);
    expect(S.phase).toBe("conclude");
  });

  it("still reads the text markers of older recordings", () => {
    const S = freshState();
    apply(S, { type: "assistant", message: { content: [{ type: "text", text: "[[axis: Oil rises]]" }] }, _t: 1 });
    expect(S.axes.map((a) => a.text)).toEqual(["Oil rises"]);
  });

  it("records agents and plugins from init", () => {
    const S = freshState();
    apply(S, {
      type: "system",
      subtype: "init",
      tools: [],
      agents: ["general-purpose"],
      plugins: [{ name: "argus", path: "/x" }],
      _t: 0,
    });
    expect(S.capabilities).toMatchObject({ agents: ["general-purpose"], plugins: ["argus"] });
  });
});

describe("the toolkit-setup fixture", () => {
  it("replays the Linear call on the default card, then with the saved toolkit", () => {
    const evs = loadSession("toolkit-setup");
    const S = freshState();
    const at = evs.findIndex((e) => e.type === "argus" && e.subtype === "turn" && e.turn === 2);
    for (const ev of evs.slice(0, at)) apply(S, ev);
    expect(S.workById.get("w:toolu_lin1")).toMatchObject({ kind: "integration", label: "search issues" });
    for (const ev of evs.slice(at)) apply(S, ev);
    expect(S.workById.get("w:toolu_lin1")).toMatchObject({ kind: "resource", icon: "ticket", label: "Linear · login" });
    expect(S.workById.get("w:toolu_tk1")).toMatchObject({ kind: "effect", permission: "allowed" });
    expect(S.capabilities?.plugins).toEqual(["argus"]);
    expect([...S.controls.values()].map((c) => c.kind)).toEqual(["elicitation", "permission"]);
  });
});
