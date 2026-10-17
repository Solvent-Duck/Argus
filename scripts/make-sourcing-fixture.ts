// Writes fixtures/sessions/sourcing.jsonl: a hand-built (not recorded) one-turn sourcing session for the fake runtime.
// The agent declares a deliverable, screens companies with present_entities (then revises the list by id: one
// added, one rescored, one dropped), flags risks on the leader with present_findings, drafts an intro email with
// present_message and revises it, then sends it through a Gmail tool. The send asks for permission, so the card
// draws the envelope; the recording allowed it, and the message turns sent.
// Run with `node scripts/make-sourcing-fixture.ts`.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

type Ev = Record<string, unknown>;
const SESSION = "2026-10-17T11-00-00";
let msg = 0;

const assistant = (t: number, content: unknown[]): Ev => ({
  type: "assistant",
  parent_tool_use_id: null,
  message: { id: `msg_${++msg}`, role: "assistant", content, usage: { input_tokens: 1400, output_tokens: 90 } },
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
const fetched = (url: string, text: string) => ({ url, code: 200, bytes: 24_000, result: text, durationMs: 650 });

const LIST = "https://clinicsoftware.example/2026-landscape";
const BRIGHT = "https://brightpath.example/about";
const NEWS = "https://healthnews.example/brightpath-breach-2026";
const SEND = "mcp__gmail__send_email";

const DRAFT_1 = [
  "Hi Dana,",
  "",
  "I lead software investments at Northwind Capital. BrightPath's growth in outpatient scheduling stood out in our 2026 screen.",
  "",
  "Would you have 30 minutes next week to talk about your plans for 2027?",
  "",
  "Best,",
  "Sam",
].join("\n");
const DRAFT_2 = [
  "Hi Dana,",
  "",
  "I lead software investments at Northwind Capital. BrightPath's growth in outpatient scheduling stood out in our 2026 screen, and your new payer integrations look like a real edge.",
  "",
  "Would you have 30 minutes before Thu Oct 22 to talk about your plans for 2027?",
  "",
  "Best,",
  "Sam",
].join("\n");
const SUBJECT = "Northwind Capital: intro and a quick question";

const sendInput = { to: ["dana@brightpath.example"], subject: SUBJECT, body: DRAFT_2 };

const events: Ev[] = [
  {
    type: "argus",
    subtype: "header",
    version: 2,
    session: SESSION,
    created: "2026-10-17T11:00:00.000Z",
    runtime: "sdk",
    _t: 0,
  },
  {
    type: "argus",
    subtype: "turn",
    turn: 1,
    text: "sourcing: find clinic-software targets for Northwind and email the best one's CEO",
    priority: "next",
    _t: 2,
  },
  {
    type: "system",
    subtype: "init",
    model: "claude-opus-5-5",
    session_id: "sdk-src-1",
    permissionMode: "default",
    tools: [
      "WebSearch",
      "WebFetch",
      argus("begin_task"),
      argus("update_task"),
      argus("present_entities"),
      argus("present_findings"),
      argus("present_message"),
      SEND,
    ],
    mcp_servers: [
      { name: "argus", status: "connected", source: "sdk" },
      { name: "gmail", status: "connected", source: "claudeai" },
    ],
    skills: [],
    slash_commands: [],
    agents: [],
    _t: 120,
  },

  use(500, "toolu_begin", argus("begin_task"), {
    id: "clinic-src",
    title: "Clinic software targets",
    goal: "A qualified shortlist and an intro to the best fit",
    outline: ["Screen", "Diligence flags", "Outreach"],
  }),
  result(530, "toolu_begin", 'Started "Clinic software targets" with 3 steps.'),
  use(700, "toolu_u1", argus("update_task"), { id: "clinic-src", steps: { Screen: "doing" } }),
  result(720, "toolu_u1", "Updated."),

  use(1100, "toolu_s1", "WebSearch", { query: "outpatient clinic scheduling software companies 2026" }),
  result(2200, "toolu_s1", "Links: ...", {
    query: "outpatient clinic scheduling software companies 2026",
    results: [
      {
        tool_use_id: "x",
        content: [
          { title: "Clinic software landscape 2026", url: LIST },
          { title: "About BrightPath", url: BRIGHT },
        ],
      },
    ],
    durationSeconds: 1.0,
  }),
  use(2600, "toolu_f1", "WebFetch", { url: LIST, prompt: "Companies with revenue and growth" }),
  result(3800, "toolu_f1", "BrightPath, Medlo, CareGrid, Tidewell, Kinto ...", fetched(LIST, "Companies")),

  use(4400, "toolu_e1", argus("present_entities"), {
    id: "targets",
    deliverable: "clinic-src",
    title: "Five clinic-software targets",
    note: "Fit: $20-80M revenue, US outpatient, founder-led",
    items: [
      {
        id: "brightpath",
        name: "BrightPath",
        subtitle: "Outpatient scheduling",
        attributes: { HQ: "Austin", Revenue: "$42M", Growth: "38%" },
        fit: { score: 91, why: "Right size, founder-led, fastest growth in the set" },
        refs: [LIST, BRIGHT],
      },
      {
        id: "medlo",
        name: "Medlo",
        subtitle: "Patient intake",
        attributes: { HQ: "Denver", Revenue: "$28M" },
        fit: { score: 74, why: "Good fit, but slower growth" },
        refs: [LIST],
      },
      {
        id: "caregrid",
        name: "CareGrid",
        subtitle: "Clinic billing",
        attributes: { HQ: "Boston", Revenue: "$95M" },
        fit: { score: 40, why: "Above the revenue band" },
        refs: [LIST],
      },
      {
        id: "tidewell",
        name: "Tidewell",
        subtitle: "Telehealth add-on",
        attributes: { HQ: "Miami", Revenue: "$12M" },
        fit: { score: 55, why: "Below the band, strong product" },
        refs: [LIST],
      },
      {
        id: "kinto",
        name: "Kinto",
        subtitle: "Scheduling for dental",
        attributes: { HQ: "Seattle", Revenue: "$33M" },
        fit: { score: 68, why: "Adjacent market" },
        refs: [LIST],
      },
    ],
  }),
  result(4430, "toolu_e1", "Added 5 (5 in the list)."),
  use(4800, "toolu_u2", argus("update_task"), {
    id: "clinic-src",
    steps: { Screen: "done", "Diligence flags": "doing" },
    lead: "targets",
  }),
  result(4820, "toolu_u2", "Updated."),

  use(5200, "toolu_f2", "WebFetch", { url: BRIGHT, prompt: "Leadership, customers, recent news" }),
  result(6400, "toolu_f2", "CEO Dana Reyes; 1,200 clinics; payer integrations launched 2026.", fetched(BRIGHT, "CEO")),
  use(6800, "toolu_f3", "WebFetch", { url: NEWS, prompt: "Breach details" }),
  result(8000, "toolu_f3", "A 2026 breach exposed 40k patient records; HHS inquiry open.", fetched(NEWS, "breach")),

  // revise the list by id: Medlo rescored, Ardent added, CareGrid dropped
  use(8400, "toolu_e2", argus("present_entities"), {
    id: "targets",
    title: "Five clinic-software targets",
    note: "Fit: $20-80M revenue, US outpatient, founder-led",
    items: [
      {
        id: "medlo",
        name: "Medlo",
        subtitle: "Patient intake",
        attributes: { HQ: "Denver", Revenue: "$28M" },
        fit: { score: 79, why: "Good fit; new hospital channel lifts growth" },
        refs: [LIST],
      },
      {
        id: "ardent",
        kind: "company",
        name: "Ardent Health IT",
        subtitle: "Clinic analytics",
        attributes: { HQ: "Nashville", Revenue: "$36M" },
        fit: { score: 70, why: "In band, founder-led" },
        refs: [LIST],
      },
    ],
    remove: ["caregrid"],
  }),
  result(8430, "toolu_e2", "Added 1, revised 1, removed 1 (5 in the list)."),

  use(8800, "toolu_r1", argus("present_findings"), {
    id: "bp-flags",
    deliverable: "clinic-src",
    title: "BrightPath: one red flag to clear first",
    items: [
      {
        id: "breach",
        severity: "critical",
        area: "Regulatory",
        statement: "A 2026 breach exposed 40k patient records; an HHS inquiry is still open",
        evidence: [NEWS],
      },
      {
        id: "concentration",
        severity: "high",
        area: "Commercial",
        statement: "Its top 3 customers are 31% of revenue",
        evidence: [BRIGHT],
      },
      {
        id: "pricing",
        severity: "medium",
        area: "Commercial",
        statement: "List prices rose 12% this year; churn effect not yet visible",
        evidence: [BRIGHT],
      },
      {
        id: "founder",
        severity: "info",
        area: "Team",
        statement: "The founder is still CEO and owns about 40%",
        status: "mitigated",
        evidence: [BRIGHT],
      },
    ],
  }),
  result(8830, "toolu_r1", "Added 4 (4 in the list)."),
  use(9100, "toolu_u3", argus("update_task"), {
    id: "clinic-src",
    steps: { "Diligence flags": "done", Outreach: "doing" },
    bottom_line: { line: "BrightPath fits best; clear the HHS inquiry before a term sheet" },
  }),
  result(9120, "toolu_u3", "Updated."),

  use(9500, "toolu_m1", argus("present_message"), {
    id: "intro-dana",
    deliverable: "clinic-src",
    to: ["dana@brightpath.example"],
    subject: SUBJECT,
    ask: "30 minutes next week to talk about 2027 plans",
    tone: "warm",
    status: "draft",
    body: DRAFT_1,
  }),
  result(9520, "toolu_m1", "Drafted."),
  use(10200, "toolu_m2", argus("present_message"), {
    id: "intro-dana",
    deliverable: "clinic-src",
    to: ["dana@brightpath.example"],
    subject: SUBJECT,
    ask: "30 minutes before Thu Oct 22 to talk about 2027 plans",
    deadline: "Thu Oct 22",
    tone: "warm",
    status: "needs-approval",
    body: DRAFT_2,
  }),
  result(10220, "toolu_m2", "Revised."),

  use(10800, "toolu_send", SEND, sendInput),
  {
    type: "argus",
    subtype: "control_request",
    id: "c1",
    kind: "permission",
    tool: SEND,
    tool_use_id: "toolu_send",
    input: sendInput,
    meta: { mcpServer: { name: "gmail", source: "claudeai" }, canAlwaysAllow: false },
    _t: 10820,
  },
  {
    type: "argus",
    subtype: "control_response",
    id: "c1",
    response: { kind: "permission", behavior: "allow" },
    _t: 12000,
  },
  result(12400, "toolu_send", "Sent. Message id 18c2f."),
  use(12800, "toolu_u4", argus("update_task"), { id: "clinic-src", steps: { Outreach: "done" } }),
  result(12820, "toolu_u4", "Updated."),

  assistant(13400, [
    {
      type: "text",
      text: "BrightPath is the best fit: $42M revenue growing 38%, founder-led, in outpatient scheduling. Clear the open HHS inquiry into its 2026 breach before a term sheet. I emailed Dana Reyes, its CEO, asking for 30 minutes before Thursday.",
    },
  ]),
  {
    type: "result",
    subtype: "success",
    is_error: false,
    result:
      "BrightPath is the best fit: $42M revenue growing 38%, founder-led, in outpatient scheduling. Clear the open HHS inquiry into its 2026 breach before a term sheet. I emailed Dana Reyes, its CEO, asking for 30 minutes before Thursday.",
    total_cost_usd: 0.14,
    usage: { output_tokens: 610 },
    _t: 13500,
  },
];

const out = join(import.meta.dirname, "../fixtures/sessions/sourcing.jsonl");
writeFileSync(out, `${events.map((e, i) => JSON.stringify({ ...e, seq: i + 1 })).join("\n")}\n`);
console.log(`wrote ${events.length} events to ${out}`);
