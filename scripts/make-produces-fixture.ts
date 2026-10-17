// Writes fixtures/runs/produces.jsonl: a hand-built (not recorded) sourcing session whose toolkit maps integration
// results onto the Board with `produces`. Two CRM searches gather into one shortlist, a spreadsheet read becomes a
// chart, an issue tracker's results become findings, and an email draft becomes an envelope, all without the agent
// calling a present_* tool. It is a saved recording (opened read-only, with its toolkit) rather than a fake-runtime
// scenario, since the fake runtime plays the bridge's own toolkit. Run with `node scripts/make-produces-fixture.ts`.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

type Ev = Record<string, unknown>;
let msg = 0;
const assistant = (t: number, content: unknown[]): Ev => ({
  type: "assistant",
  parent_tool_use_id: null,
  message: { id: `msg_${++msg}`, role: "assistant", content, usage: { input_tokens: 1400, output_tokens: 90 } },
  _t: t,
});
const use = (t: number, id: string, name: string, input: Ev) => assistant(t, [{ type: "tool_use", id, name, input }]);
const json = (t: number, id: string, body: unknown): Ev => ({
  type: "user",
  parent_tool_use_id: null,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: JSON.stringify(body) }] },
  _t: t,
});

const toolkit = [
  {
    match: "mcp__crm__search_companies",
    kind: "resource",
    icon: "database",
    label: "CRM · {input.query}",
    summary: "{result.total} companies",
    readOnly: true,
    produces: {
      object: "entities",
      id: "crm-shortlist",
      title: "Behavioral health targets",
      items: "result.companies",
      item: {
        id: "{item.domain}",
        name: "{item.name}",
        subtitle: "{item.city}, {item.state}",
        attributes: { Revenue: "item.revenue", Sites: "item.sites" },
        fit: "item.fit",
        why: "{item.note}",
      },
    },
  },
  {
    match: "mcp__sheets__read_range",
    kind: "resource",
    icon: "chart",
    label: "Sheets · {input.range}",
    readOnly: true,
    produces: {
      object: "view",
      id: "sheet-revenue",
      title: "Target revenue by state",
      intent: "compare",
      rows: "result.values",
      fields: [
        { name: "state", type: "nominal", value: "item[0]" },
        { name: "revenue", type: "quantitative", unit: "$M", value: "item[1]" },
      ],
    },
  },
  {
    match: "mcp__tracker__list_issues",
    kind: "resource",
    icon: "ticket",
    label: "Tracker · {input.project}",
    readOnly: true,
    produces: {
      object: "findings",
      id: "dd-issues",
      title: "Open diligence issues",
      items: "result.issues",
      item: { id: "{item.key}", severity: "item.priority", statement: "{item.title}", area: "{item.component}" },
    },
  },
  {
    match: "mcp__gmail__create_draft",
    kind: "effect",
    icon: "mail",
    label: "Draft · {input.subject}",
    produces: {
      object: "message",
      id: "{result.id}",
      to: "input.to",
      subject: "{input.subject}",
      ask: "{input.subject}",
      body: "input.body",
      status: "needs-approval",
    },
  },
];

const events: Ev[] = [
  {
    type: "argus",
    subtype: "header",
    version: 2,
    session: "2026-10-17T15-00-00",
    created: "2026-10-17T15:00:00.000Z",
    runtime: "sdk",
    _t: 0,
  },
  { type: "argus", subtype: "toolkit", entries: toolkit, files: ["argus.toolkit.json"], _t: 1 },
  {
    type: "argus",
    subtype: "turn",
    turn: 1,
    text: "Find behavioral health targets in the Southeast and line up an intro.",
    priority: "next",
    _t: 2,
  },
  {
    type: "system",
    subtype: "init",
    model: "claude-opus-5-5",
    session_id: "sdk-produces-1",
    permissionMode: "default",
    tools: [
      "mcp__crm__search_companies",
      "mcp__sheets__read_range",
      "mcp__tracker__list_issues",
      "mcp__gmail__create_draft",
    ],
    mcp_servers: [
      { name: "crm", status: "connected", source: "user" },
      { name: "sheets", status: "connected", source: "user" },
      { name: "tracker", status: "connected", source: "user" },
      { name: "gmail", status: "connected", source: "claudeai" },
    ],
    skills: [],
    slash_commands: [],
    agents: [],
    _t: 100,
  },
  use(400, "toolu_begin", "mcp__argus__begin_task", {
    id: "bh",
    title: "Southeast behavioral health",
    preset: "sourcing",
  }),
  json(440, "toolu_begin", "Started."),

  use(900, "toolu_crm1", "mcp__crm__search_companies", { query: "behavioral health FL" }),
  json(2000, "toolu_crm1", {
    total: 2,
    companies: [
      {
        name: "Harbor Behavioral",
        domain: "harbor.example",
        city: "Tampa",
        state: "FL",
        revenue: "$28M",
        sites: 9,
        fit: 0.86,
        note: "Founder-owned, growing 20%",
      },
      {
        name: "Coastal Care Partners",
        domain: "coastal.example",
        city: "Jacksonville",
        state: "FL",
        revenue: "$14M",
        sites: 5,
        fit: 0.58,
        note: "Small but profitable",
      },
    ],
  }),
  use(2400, "toolu_crm2", "mcp__crm__search_companies", { query: "behavioral health GA" }),
  json(3400, "toolu_crm2", {
    total: 1,
    companies: [
      {
        name: "Pinecrest Recovery",
        domain: "pinecrest.example",
        city: "Atlanta",
        state: "GA",
        revenue: "$19M",
        sites: 6,
        fit: 0.71,
        note: "Strong payer contracts",
      },
    ],
  }),
  use(3800, "toolu_sheet", "mcp__sheets__read_range", { sheet: "Targets", range: "A2:B5" }),
  json(4600, "toolu_sheet", {
    values: [
      ["FL", "42"],
      ["GA", "19"],
      ["SC", "8.5"],
    ],
  }),
  use(5000, "toolu_issues", "mcp__tracker__list_issues", { project: "Harbor DD" }),
  json(5800, "toolu_issues", {
    issues: [
      { key: "HB-3", priority: "P1", title: "Two clinics lack current licenses", component: "Regulatory" },
      { key: "HB-7", priority: "minor", title: "Payroll system due for replacement", component: "Operations" },
    ],
  }),
  use(6200, "toolu_draft", "mcp__gmail__create_draft", {
    to: ["ceo@harbor.example"],
    subject: "Intro call next week?",
    body: "Hi Maya,\n\nWe've followed Harbor's growth in Tampa and would love 30 minutes next week to learn more.\n\nBest,\nJordan",
  }),
  json(6900, "toolu_draft", { id: "draft-81", threadId: "t-9" }),
  assistant(7400, [
    {
      type: "text",
      text: "Harbor Behavioral is the strongest fit (Tampa, $28M, 9 sites), ahead of Pinecrest and Coastal. Two Harbor clinics need license renewals. I drafted an intro to Harbor's CEO for you to approve.",
    },
  ]),
  {
    type: "result",
    subtype: "success",
    is_error: false,
    result:
      "Harbor Behavioral is the strongest fit (Tampa, $28M, 9 sites), ahead of Pinecrest and Coastal. Two Harbor clinics need license renewals. I drafted an intro to Harbor's CEO for you to approve.",
    total_cost_usd: 0.07,
    usage: { output_tokens: 260 },
    _t: 7500,
  },
];

const out = join(import.meta.dirname, "../fixtures/runs/produces.jsonl");
writeFileSync(out, `${events.map((e, i) => JSON.stringify({ ...e, seq: i + 1 })).join("\n")}\n`);
console.log(`wrote ${events.length} events to ${out}`);
