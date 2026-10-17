// Writes fixtures/sessions/marks.jsonl: a hand-built (not recorded) one-turn session for the fake runtime that
// presents one view per phase-4 mark (point, waterfall, funnel, timeline, facet) through present_view, letting the
// chooser pick each, plus two views that say in `unmet` what the agent wanted and couldn't get.
// Run with `node scripts/make-marks-fixture.ts`.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

type Ev = Record<string, unknown>;
let msg = 0;
const SRC = "https://portfolio.example/q3-2026";
const assistant = (t: number, content: unknown[]): Ev => ({
  type: "assistant",
  parent_tool_use_id: null,
  message: { id: `msg_${++msg}`, role: "assistant", content, usage: { input_tokens: 1200, output_tokens: 80 } },
  _t: t,
});
const result = (t: number, id: string, text: string, structured?: unknown): Ev => ({
  type: "user",
  parent_tool_use_id: null,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
  ...(structured !== undefined ? { tool_use_result: structured } : {}),
  _t: t,
});
const view = (t: number, id: string, input: Ev): Ev[] => [
  assistant(t, [{ type: "tool_use", id, name: "mcp__argus__present_view", input: { deliverable: "q3", ...input } }]),
  result(t + 40, id, "Shown on the canvas."),
];
const rows = (list: Record<string, unknown>[]) => list.map((r) => ({ ...r, ref: SRC }));

const regions = ["Northeast", "Southeast", "Midwest", "Texas", "West", "Mountain", "Plains"];
const events: Ev[] = [
  {
    type: "argus",
    subtype: "header",
    version: 2,
    session: "2026-10-17T12-00-00",
    created: "2026-10-17T12:00:00.000Z",
    runtime: "sdk",
    _t: 0,
  },
  {
    type: "argus",
    subtype: "turn",
    turn: 1,
    text: "marks: review the portfolio's Q3 in charts",
    priority: "next",
    _t: 2,
  },
  {
    type: "system",
    subtype: "init",
    model: "claude-opus-5-5",
    session_id: "sdk-marks-1",
    permissionMode: "default",
    tools: ["WebFetch", "mcp__argus__begin_task", "mcp__argus__update_task", "mcp__argus__present_view"],
    mcp_servers: [{ name: "argus", status: "connected", source: "sdk" }],
    skills: [],
    slash_commands: [],
    agents: [],
    _t: 100,
  },
  assistant(400, [
    {
      type: "tool_use",
      id: "toolu_begin",
      name: "mcp__argus__begin_task",
      input: {
        id: "q3",
        title: "Portfolio Q3 review",
        outline: ["Peers", "EBITDA bridge", "Pipeline", "Milestones", "Regions"],
      },
    },
  ]),
  result(440, "toolu_begin", "Started."),
  assistant(800, [{ type: "tool_use", id: "toolu_f1", name: "WebFetch", input: { url: SRC, prompt: "Q3 numbers" } }]),
  result(1800, "toolu_f1", "Q3 portfolio data.", {
    url: SRC,
    code: 200,
    bytes: 20_000,
    result: "Q3 portfolio data.",
    durationMs: 600,
  }),

  ...view(2400, "toolu_v1", {
    id: "peers",
    title: "Faster growers run thinner margins",
    intent: "relationship",
    fields: [
      { name: "company", type: "nominal" },
      { name: "growth", type: "quantitative", unit: "%" },
      { name: "margin", type: "quantitative", unit: "%" },
    ],
    rows: rows(
      [
        ["Acme", 12, 18],
        ["Beta", 30, 6],
        ["Cora", 8, 22],
        ["Dyna", 20, 14],
        ["Eon", 15, 15],
        ["Fala", 25, 9],
      ].map(([company, growth, margin]) => ({ company, growth, margin })),
    ),
    emphasis: [{ where: { company: "Beta" }, note: "Fastest, thinnest" }],
  }),
  ...view(3200, "toolu_v2", {
    id: "bridge",
    title: "Price carried EBITDA to $110M",
    intent: "flow",
    fields: [
      { name: "step", type: "nominal" },
      { name: "ebitda", type: "quantitative", unit: "$M" },
    ],
    rows: rows(
      [
        ["FY25", 100],
        ["Price", 12],
        ["Volume", -5],
        ["Mix", 3],
        ["FY26", 110],
      ].map(([step, ebitda]) => ({ step, ebitda })),
    ),
  }),
  ...view(4000, "toolu_v3", {
    id: "pipeline",
    title: "3 LOIs from 140 sourced",
    intent: "flow",
    fields: [
      { name: "stage", type: "ordinal", scale: ["Sourced", "Screened", "Met", "LOI"] },
      { name: "companies", type: "quantitative" },
    ],
    rows: rows(
      [
        ["Sourced", 140],
        ["Screened", 40],
        ["Met", 12],
        ["LOI", 3],
      ].map(([stage, companies]) => ({ stage, companies })),
    ),
  }),
  ...view(4800, "toolu_v4", {
    id: "milestones",
    title: "Close is set for September",
    intent: "sequence",
    fields: [
      { name: "date", type: "temporal" },
      { name: "event", type: "nominal" },
      { name: "owner", type: "nominal" },
    ],
    rows: rows(
      [
        ["2026-03-15", "First call", "Partner"],
        ["2026-05-02", "Management meeting", "Deal team"],
        ["2026-06-01", "LOI signed", "Deal team"],
        ["2026-09-30", "Close", "Legal"],
      ].map(([date, event, owner]) => ({ date, event, owner })),
    ),
    emphasis: [{ where: { event: "Close" } }],
  }),
  ...view(5600, "toolu_v5", {
    id: "regions",
    title: "Texas and the West lead growth",
    intent: "trend",
    fields: [
      { name: "quarter", type: "temporal" },
      { name: "region", type: "nominal" },
      { name: "revenue", type: "quantitative", unit: "$M" },
    ],
    rows: rows(
      regions.flatMap((region, k) =>
        ["2025-Q3", "2025-Q4", "2026-Q1", "2026-Q2", "2026-Q3"].map((quarter, i) => ({
          quarter,
          region,
          revenue: 20 + k * 3 + i * (k % 4),
        })),
      ),
    ),
  }),
  // what the grammar can't draw yet, said in unmet
  ...view(6400, "toolu_v6", {
    id: "fund-flows",
    title: "Where Fund III's capital went",
    intent: "flow",
    fields: [
      { name: "from", type: "nominal" },
      { name: "to", type: "nominal" },
      { name: "usd", type: "quantitative", unit: "$M" },
    ],
    rows: rows([
      { from: "LPs", to: "Fund III", usd: 500 },
      { from: "Fund III", to: "Healthcare services", usd: 320 },
      { from: "Fund III", to: "Health IT", usd: 140 },
    ]),
    unmet: "wanted a Sankey of capital from LPs through the fund to sectors",
  }),
  ...view(7200, "toolu_v7", {
    id: "footprint",
    title: "Clinics by state",
    intent: "distribution",
    fields: [
      { name: "state", type: "nominal" },
      { name: "clinics", type: "quantitative" },
    ],
    rows: rows([
      { state: "TX", clinics: 41 },
      { state: "FL", clinics: 22 },
      { state: "GA", clinics: 12 },
    ]),
    unmet: "wanted a map of clinics by state",
  }),
  assistant(8000, [
    {
      type: "tool_use",
      id: "toolu_u1",
      name: "mcp__argus__update_task",
      input: {
        id: "q3",
        steps: { Peers: "done", "EBITDA bridge": "done", Pipeline: "done", Milestones: "done", Regions: "done" },
        bottom_line: { line: "A solid Q3: price carried EBITDA to $110M, close on track for September" },
        lead: "bridge",
      },
    },
  ]),
  result(8040, "toolu_u1", "Updated."),
  assistant(8600, [
    {
      type: "text",
      text: "A solid Q3: price carried EBITDA from $100M to $110M, three LOIs came out of 140 sourced, and the close is on track for September.",
    },
  ]),
  {
    type: "result",
    subtype: "success",
    is_error: false,
    result:
      "A solid Q3: price carried EBITDA from $100M to $110M, three LOIs came out of 140 sourced, and the close is on track for September.",
    total_cost_usd: 0.09,
    usage: { output_tokens: 300 },
    _t: 8700,
  },
];

const out = join(import.meta.dirname, "../fixtures/sessions/marks.jsonl");
writeFileSync(out, `${events.map((e, i) => JSON.stringify({ ...e, seq: i + 1 })).join("\n")}\n`);
console.log(`wrote ${events.length} events to ${out}`);
