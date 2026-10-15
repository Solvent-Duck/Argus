import { readFileSync } from "node:fs";
import { type AgentEvent, apply, buildScene, freshState, parseJsonl, type SceneNode } from "@argus/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VisualNode, type VisualSceneNode } from "./VisualNode.tsx";

const call = (id: string, kind: string, input: Record<string, unknown>): AgentEvent[] => [
  {
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name: `mcp__argus__present_${kind}`, input }] },
  },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } },
];

/** Presents visuals through the real adapter and scene, and returns their scene nodes. */
function nodesFor(...calls: [string, Record<string, unknown>][]): VisualSceneNode[] {
  const S = freshState();
  calls.forEach(([kind, input], i) => {
    for (const ev of call(`t${i}`, kind, input)) apply(S, ev);
  });
  return buildScene(S, Number.POSITIVE_INFINITY).nodes.filter((n): n is VisualSceneNode => n.type === "visual");
}
const html = (n: SceneNode) => renderToStaticMarkup(createElement(VisualNode, { n: n as VisualSceneNode }));
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

const bar = {
  id: "b",
  title: "Capex",
  categories: ["Exxon", "Chevron", "Shell"],
  series: [{ name: "2024", values: [28, 17, 22] }],
  unit: "$B",
};
const donut = {
  id: "d",
  title: "Mix",
  slices: [
    { label: "Permian", value: 6 },
    { label: "Bakken", value: 3 },
    { label: "Other", value: 1 },
  ],
};

describe("VisualNode on the sample run", () => {
  const events = parseJsonl(
    readFileSync(new URL("../../../../fixtures/runs/sample-oil-gas.jsonl", import.meta.url), "utf8"),
  );
  const S = freshState();
  for (const ev of events) apply(S, ev);
  const nodes = buildScene(S, Number.POSITIVE_INFINITY).nodes.filter((n): n is VisualSceneNode => n.type === "visual");

  it("draws all four visuals without a bad coordinate", () => {
    expect(nodes).toHaveLength(4);
    for (const n of nodes) {
      const out = html(n);
      expect(out).not.toMatch(/NaN|undefined|Infinity/);
      expect(out).toContain(n.visual.title);
    }
  });

  it("shows where each number came from", () => {
    const traces = nodes.map((n) => html(n).match(/class="vis-trace (\w+)"/)?.[1] ?? null);
    expect(traces).toEqual(["read", "read", "computed", null]);
  });
});

describe("bar charts", () => {
  it("draws one mark per value, a legend only for several series, and a hit area per category", () => {
    const [single] = nodesFor(["bar", bar]);
    const one = html(single as VisualSceneNode);
    expect(count(one, /<path d="M[^"]*" fill="var\(--series-1\)"/g)).toBe(3);
    expect(count(one, /class="hit"/g)).toBe(3);
    expect(one).not.toContain("vis-legend");

    const [multi] = nodesFor([
      "bar",
      { ...bar, series: [...bar.series, { name: "2025", values: [30, 19, 20] }], stacked: false },
    ]);
    const two = html(multi as VisualSceneNode);
    expect(two).toContain("vis-legend");
    expect(count(two, /fill="var\(--series-2\)"/g)).toBe(3);
  });

  it("gives every category its values in the screen-reader table", () => {
    const [n] = nodesFor(["bar", bar]);
    const out = html(n as VisualSceneNode);
    expect(out).toContain('<div class="sr-only"><table><caption>Capex</caption>');
    for (const c of bar.categories) expect(out).toContain(`<th scope="row">${c}</th>`);
    expect(out).toContain("<td>28 $B</td>");
  });
});

describe("donuts", () => {
  it("draws a slice and a legend row for each part, with shares that name the whole", () => {
    const [n] = nodesFor(["donut", donut]);
    const out = html(n as VisualSceneNode);
    expect(count(out, /class="slice"/g)).toBe(3);
    expect(out).toContain("60%");
    expect(out).toContain("30%");
    expect(out).toContain("10%");
    expect(out).toContain("total");
  });
});

describe("metrics and callouts", () => {
  it("writes the delta with its sign and a trend line", () => {
    const [n] = nodesFor([
      "metric",
      {
        id: "m",
        title: "Brent",
        value: 114,
        unit: "$/b",
        delta: { value: 23, label: "vs Aug", good: "down" },
        spark: [1, 2, 3],
      },
    ]);
    const out = html(n as VisualSceneNode);
    expect(out).toContain("vis-delta bad");
    expect(out).toContain("+23 vs Aug");
    expect(out).toContain("vis-spark");
    expect(out).toContain("114 $/b");
  });

  it("labels the tone and wraps the body in lines", () => {
    const [n] = nodesFor([
      "callout",
      {
        id: "c",
        title: "Flat",
        tone: "caveat",
        body: "Output was flat while rig counts rose, so efficiency gains explain it.",
      },
    ]);
    const out = html(n as VisualSceneNode);
    expect(out).toContain("Caveat");
    expect(count(out, /<div>Output was|<div>[a-z]/gi)).toBeGreaterThanOrEqual(2);
    expect(out).not.toContain("vis-trace"); // a conclusion cites nothing and is not flagged
  });
});

describe("agent text is data", () => {
  it("never reaches the page as markup", () => {
    const evil = `<img src=x onerror="alert(1)">`;
    const nodes = nodesFor(
      ["bar", { ...bar, title: evil, categories: [evil, "b", "c"], series: [{ name: evil, values: [1, 2, 3] }] }],
      ["donut", { ...donut, title: evil, slices: [{ label: evil, value: 1 }, ...donut.slices.slice(1)] }],
      ["metric", { id: "m", title: evil, value: "n/a", note: evil }],
      ["callout", { id: "c", title: evil, tone: "finding", body: evil }],
    );
    expect(nodes).toHaveLength(4);
    for (const n of nodes) {
      const out = html(n);
      expect(out).not.toContain("<img");
      expect(out).toContain("&lt;img");
    }
  });
});
