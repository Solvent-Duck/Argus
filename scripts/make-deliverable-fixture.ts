// Writes fixtures/sessions/deliverable.jsonl: a hand-built (not recorded) one-turn diligence session for the fake
// runtime. The agent declares a deliverable with begin_task, marks steps as it reads, presents a revenue trend, a
// red/amber/green status matrix and a findings table through present_view, and keeps a bottom line current.
// Run with `node scripts/make-deliverable-fixture.ts`.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

type Ev = Record<string, unknown>;
const SESSION = "2026-10-17T09-00-00";
let msg = 0;

const assistant = (t: number, content: unknown[]): Ev => ({
  type: "assistant",
  parent_tool_use_id: null,
  message: { id: `msg_${++msg}`, role: "assistant", content, usage: { input_tokens: 1200, output_tokens: 80 } },
  _t: t,
});
const use = (t: number, id: string, name: string, input: Ev) => assistant(t, [{ type: "tool_use", id, name, input }]);
const result = (t: number, id: string, text: string, structured?: unknown): Ev => ({
  type: "user",
  parent_tool_use_id: null,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
  ...(structured !== undefined ? { tool_use_result: structured } : {}),
  _t: t,
});
const argus = (name: string) => `mcp__argus__${name}`;
const fetched = (url: string, text: string) => ({ url, code: 200, bytes: 30_000, result: text, durationMs: 700 });

const FIN = "https://acmehealth.example/investors/q2-2026";
const PAYER = "https://acmehealth.example/dataroom/payer-mix";
const CMS = "https://www.cms.gov/newsroom/fact-sheets/2027-physician-fee-schedule";

const events: Ev[] = [
  {
    type: "argus",
    subtype: "header",
    version: 2,
    session: SESSION,
    created: "2026-10-17T09:00:00.000Z",
    runtime: "sdk",
    _t: 0,
  },
  {
    type: "argus",
    subtype: "turn",
    turn: 1,
    text: "deliverable: run first-pass diligence on Acme Health. Go or no-go for IC on Friday?",
    priority: "next",
    _t: 2,
  },
  {
    type: "system",
    subtype: "init",
    model: "claude-opus-5-5",
    session_id: "sdk-dd-1",
    permissionMode: "default",
    tools: ["WebSearch", "WebFetch", "Read", argus("begin_task"), argus("update_task"), argus("present_view")],
    mcp_servers: [{ name: "argus", status: "connected", source: "sdk" }],
    skills: [],
    slash_commands: [],
    agents: [],
    _t: 120,
  },

  use(600, "toolu_begin", argus("begin_task"), {
    id: "acme-dd",
    title: "Acme Health diligence",
    goal: "Go / no-go for IC on Friday",
    preset: "diligence",
    outline: ["Financial", "Commercial", "Regulatory", "Team", "Data-room requests"],
  }),
  result(640, "toolu_begin", 'Started "Acme Health diligence" with 5 steps.'),
  use(900, "toolu_u1", argus("update_task"), { id: "acme-dd", steps: { Financial: "doing" } }),
  result(920, "toolu_u1", "Updated."),

  use(1400, "toolu_s1", "WebSearch", { query: "Acme Health revenue 2026 quarterly results" }),
  result(2600, "toolu_s1", "Links: ...", {
    query: "Acme Health revenue 2026 quarterly results",
    results: [
      {
        tool_use_id: "x",
        content: [
          { title: "Acme Health Q2 2026 results", url: FIN },
          { title: "Acme Health payer mix (data room)", url: PAYER },
        ],
      },
    ],
    durationSeconds: 1.1,
  }),
  use(3200, "toolu_f1", "WebFetch", { url: FIN, prompt: "Quarterly revenue" }),
  result(
    4800,
    "toolu_f1",
    "Revenue by quarter ($M): 2024 Q3 18.2 ... 2026 Q2 31.0.",
    fetched(FIN, "Revenue by quarter ($M)"),
  ),

  use(5600, "toolu_v1", argus("present_view"), {
    id: "acme-revenue",
    deliverable: "acme-dd",
    title: "Revenue up 70% in two years",
    intent: "trend",
    fields: [
      { name: "quarter", type: "temporal" },
      { name: "revenue", type: "quantitative", unit: "$M" },
    ],
    rows: [
      ["2024-Q3", 18.2],
      ["2024-Q4", 19.6],
      ["2025-Q1", 21.0],
      ["2025-Q2", 22.9],
      ["2025-Q3", 24.8],
      ["2025-Q4", 26.7],
      ["2026-Q1", 28.9],
      ["2026-Q2", 31.0],
    ].map(([quarter, revenue]) => ({ quarter, revenue, ref: FIN })),
  }),
  result(5640, "toolu_v1", "Shown on the canvas as line."),
  use(6000, "toolu_u2", argus("update_task"), { id: "acme-dd", steps: { Financial: "done", Commercial: "doing" } }),
  result(6020, "toolu_u2", "Updated."),

  use(6800, "toolu_f2", "WebFetch", { url: PAYER, prompt: "Payer mix by year" }),
  result(8600, "toolu_f2", "Medicaid share rose from 18% to 34% since 2024.", fetched(PAYER, "Medicaid share rose")),
  use(9200, "toolu_f3", "WebFetch", { url: CMS, prompt: "2027 rate changes" }),
  result(10800, "toolu_f3", "Proposed 2.8% cut to the conversion factor.", fetched(CMS, "Proposed 2.8% cut")),

  use(11600, "toolu_v2", argus("present_view"), {
    id: "acme-matrix",
    deliverable: "acme-dd",
    title: "Commercial and regulatory carry the risk",
    intent: "status",
    fields: [
      { name: "workstream", type: "nominal" },
      { name: "dimension", type: "nominal" },
      { name: "rating", type: "ordinal", scale: ["red", "amber", "green"] },
    ],
    rows: [
      ["Financial", "Growth", "green", FIN],
      ["Financial", "Margin", "amber", FIN],
      ["Financial", "Cash", "green", FIN],
      ["Commercial", "Growth", "green", PAYER],
      ["Commercial", "Margin", "red", PAYER],
      ["Commercial", "Cash", "amber", PAYER],
      ["Regulatory", "Growth", "amber", CMS],
      ["Regulatory", "Margin", "red", CMS],
      ["Regulatory", "Cash", "amber", CMS],
      ["Team", "Growth", "green", FIN],
      ["Team", "Margin", "green", FIN],
      ["Team", "Cash", "green", FIN],
    ].map(([workstream, dimension, rating, ref]) => ({ workstream, dimension, rating, ref })),
    emphasis: [{ where: { workstream: "Commercial", dimension: "Margin" }, note: "Medicaid share doubled" }],
  }),
  result(11640, "toolu_v2", "Shown on the canvas as heatmap."),
  use(12000, "toolu_u3", argus("update_task"), {
    id: "acme-dd",
    steps: {
      Commercial: "done",
      Regulatory: { status: "blocked", note: "Waiting on the final 2027 fee schedule" },
      Team: "done",
    },
    bottom_line: {
      line: "Hold: growth is real, but a Medicaid shift and a 2027 rate cut squeeze margin",
      verdict: "hold",
      confidence: "medium",
    },
    lead: "acme-matrix",
  }),
  result(12020, "toolu_u3", "Updated."),

  use(12800, "toolu_v3", argus("present_view"), {
    id: "acme-findings",
    deliverable: "acme-dd",
    title: "Three findings for IC",
    intent: "status",
    mark: "table",
    fields: [
      { name: "finding", type: "nominal" },
      { name: "workstream", type: "nominal" },
      { name: "severity", type: "ordinal", scale: ["critical", "serious", "warning"] },
    ],
    rows: [
      { finding: "Medicaid share 18% → 34% since 2024", workstream: "Commercial", severity: "critical", ref: PAYER },
      { finding: "Proposed 2.8% Medicare rate cut", workstream: "Regulatory", severity: "serious", ref: CMS },
      { finding: "Gross margin down 3 pts YoY", workstream: "Financial", severity: "warning", ref: FIN },
    ],
  }),
  result(12840, "toolu_v3", "Shown on the canvas as table."),
  use(13200, "toolu_u4", argus("update_task"), { id: "acme-dd", steps: { "Data-room requests": "doing" } }),
  result(13220, "toolu_u4", "Updated."),

  assistant(14000, [
    {
      type: "text",
      text: "Hold for now. Acme's revenue grew about 70% in two years, but its Medicaid share nearly doubled to 34% and CMS proposes a 2.8% Medicare rate cut for 2027, which together squeeze margin. Ask for the payer-level contribution margins and wait for the final fee schedule before IC.",
    },
  ]),
  {
    type: "result",
    subtype: "success",
    is_error: false,
    result:
      "Hold for now. Acme's revenue grew about 70% in two years, but its Medicaid share nearly doubled to 34% and CMS proposes a 2.8% Medicare rate cut for 2027, which together squeeze margin. Ask for the payer-level contribution margins and wait for the final fee schedule before IC.",
    total_cost_usd: 0.18,
    usage: { output_tokens: 520 },
    _t: 14100,
  },
];

const out = join(import.meta.dirname, "../fixtures/sessions/deliverable.jsonl");
writeFileSync(out, `${events.map((e, i) => JSON.stringify({ ...e, seq: i + 1 })).join("\n")}\n`);
console.log(`wrote ${events.length} events to ${out}`);
