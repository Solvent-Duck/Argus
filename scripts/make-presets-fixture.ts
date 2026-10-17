// Writes fixtures/sessions/presets-setup.jsonl: a hand-built (not recorded) two-turn session for the fake runtime.
// Turn 1 saves a team preset ("IC memo") with save_presets, which the user approves on its review card; the fake
// runtime then saves it for real, so the bridge streams it as argus/presets. Turn 2 begins a task with that preset.
// Run with `node scripts/make-presets-fixture.ts`.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

type Ev = Record<string, unknown>;
let msg = 0;
const assistant = (t: number, content: unknown[]): Ev => ({
  type: "assistant",
  parent_tool_use_id: null,
  message: { id: `msg_${++msg}`, role: "assistant", content, usage: { input_tokens: 1200, output_tokens: 90 } },
  _t: t,
});
const result = (t: number, id: string, text: string): Ev => ({
  type: "user",
  parent_tool_use_id: null,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
  _t: t,
});
const done = (t: number, text: string): Ev[] => [
  assistant(t - 100, [{ type: "text", text }]),
  {
    type: "result",
    subtype: "success",
    is_error: false,
    result: text,
    total_cost_usd: 0.03,
    usage: { output_tokens: 120 },
    _t: t,
  },
];
const init = (t: number): Ev => ({
  type: "system",
  subtype: "init",
  model: "claude-opus-5-5",
  session_id: "sdk-presets-1",
  permissionMode: "default",
  tools: ["mcp__argus__save_presets", "mcp__argus__begin_task", "mcp__argus__update_task", "mcp__argus__present_view"],
  mcp_servers: [{ name: "argus", status: "connected", source: "sdk" }],
  skills: ["argus:setup"],
  slash_commands: [],
  agents: [],
  _t: t,
});

const IC_MEMO = {
  id: "ic-memo",
  title: "IC memo",
  use: "The memo we take to investment committee.",
  outline: ["Thesis", "Market", "Returns", "Risks", "Ask"],
  bottomLine: "The ask and the expected return, e.g. 'Invest $40M for a 3.1x base case'.",
  verdict: true,
  panels: [
    {
      name: "Returns",
      lead: true,
      tool: "present_view",
      why: "Downside, base and upside.",
      mark: "bar",
      example: {
        intent: "compare",
        fields: [
          { name: "case", type: "nominal" },
          { name: "moic", type: "quantitative", unit: "x" },
        ],
        rows: [
          { case: "Downside", moic: 1.4 },
          { case: "Base", moic: 3.1 },
          { case: "Upside", moic: 4.5 },
        ],
      },
    },
    {
      name: "Risks",
      tool: "present_findings",
      why: "What breaks the case.",
      fill: "one item per risk: severity, area, statement.",
    },
  ],
  tips: ["Put the ask in the bottom line from the start."],
};

const events: Ev[] = [
  {
    type: "argus",
    subtype: "header",
    version: 2,
    session: "2026-10-17T18-00-00",
    created: "2026-10-17T18:00:00.000Z",
    runtime: "sdk",
    _t: 0,
  },
  {
    type: "argus",
    subtype: "turn",
    turn: 1,
    text: "presets-setup: add a preset for our IC memos",
    priority: "next",
    _t: 2,
  },
  init(100),
  assistant(800, [
    { type: "tool_use", id: "toolu_sp1", name: "mcp__argus__save_presets", input: { presets: [IC_MEMO] } },
  ]),
  {
    type: "argus",
    subtype: "control_request",
    id: "c1",
    kind: "permission",
    tool: "mcp__argus__save_presets",
    tool_use_id: "toolu_sp1",
    input: { presets: [IC_MEMO] },
    meta: { mcpServer: { name: "argus", source: "sdk" }, canAlwaysAllow: false },
    _t: 850,
  },
  {
    type: "argus",
    subtype: "control_response",
    id: "c1",
    response: { kind: "permission", behavior: "allow" },
    _t: 3000,
  },
  result(3100, "toolu_sp1", "Saved 1 preset (1 for the team) to ~/.argus/presets.json. begin_task can use them now."),
  ...done(
    3800,
    "I saved an IC memo preset: five steps from thesis to ask, a returns chart as its lead, and a risks list.",
  ),

  { type: "argus", subtype: "turn", turn: 2, text: "Start the IC memo for Acme Health", priority: "next", _t: 6000 },
  init(6100),
  assistant(6600, [
    {
      type: "tool_use",
      id: "toolu_b1",
      name: "mcp__argus__begin_task",
      input: { id: "acme-ic", title: "Acme Health IC memo", preset: "ic-memo" },
    },
  ]),
  result(6650, "toolu_b1", 'Started "Acme Health IC memo" with 5 steps (Thesis, Market, Returns, Risks, Ask).'),
  assistant(7400, [
    {
      type: "tool_use",
      id: "toolu_u1",
      name: "mcp__argus__update_task",
      input: {
        id: "acme-ic",
        steps: { Thesis: "done", Market: "doing" },
        bottom_line: { line: "Leaning invest: $40M for a 3.1x base case", verdict: "go" },
      },
    },
  ]),
  result(7450, "toolu_u1", "Updated."),
  ...done(
    8200,
    "The memo is started: the thesis is down and I'm on the market section. Leaning invest, $40M for a 3.1x base case.",
  ),
];

const out = join(import.meta.dirname, "../fixtures/sessions/presets-setup.jsonl");
writeFileSync(out, `${events.map((e, i) => JSON.stringify({ ...e, seq: i + 1 })).join("\n")}\n`);
console.log(`wrote ${events.length} events to ${out}`);
