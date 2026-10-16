// Writes fixtures/sessions/subagents.jsonl: a hand-built (not recorded) one-turn session for the fake runtime.
// The main agent starts an Explore sub-agent that searches, reads and starts a nested sub-agent of its own, then a
// background sub-agent that keeps working (with progress) until it finishes or is stopped from the canvas.
// Run with `node scripts/make-subagent-fixture.ts`.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

type Ev = Record<string, unknown>;
const SESSION = "2026-10-16T09-00-00";
let msg = 0;

const assistant = (t: number, content: unknown[], parent: string | null = null): Ev => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { id: `msg_${++msg}`, role: "assistant", content, usage: { input_tokens: 900, output_tokens: 60 } },
  _t: t,
});
const use = (t: number, id: string, name: string, input: Ev, parent: string | null = null) =>
  assistant(t, [{ type: "tool_use", id, name, input }], parent);
const result = (t: number, id: string, text: string, structured?: unknown, parent: string | null = null): Ev => ({
  type: "user",
  parent_tool_use_id: parent,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
  ...(structured !== undefined ? { tool_use_result: structured } : {}),
  _t: t,
});
const sys = (t: number, subtype: string, fields: Ev): Ev => ({ type: "system", subtype, ...fields, _t: t });
const search = (query: string, links: [string, string][]) => ({
  query,
  results: [{ tool_use_id: "x", content: links.map(([title, url]) => ({ title, url })) }],
  durationSeconds: 1.2,
});
const agentDone = (text: string, tokens: number, tools: number, ms: number) => ({
  status: "completed",
  agentId: "a",
  content: [{ type: "text", text }],
  totalTokens: tokens,
  totalToolUseCount: tools,
  totalDurationMs: ms,
  prompt: "",
});

const A = "toolu_agent_explore";
const N = "toolu_agent_nested";
const B = "toolu_agent_bg";

const events: Ev[] = [
  {
    type: "argus",
    subtype: "header",
    version: 2,
    session: SESSION,
    created: "2026-10-16T09:00:00.000Z",
    runtime: "sdk",
    _t: 0,
  },
  {
    type: "argus",
    subtype: "turn",
    turn: 1,
    text: "subagents: who supplies EV batteries, and where are cobalt prices heading?",
    priority: "next",
    _t: 2,
  },
  sys(120, "init", {
    model: "claude-opus-5-5",
    session_id: "sdk-sub-1",
    permissionMode: "default",
    tools: ["WebSearch", "WebFetch", "Read", "Agent", "TodoWrite"],
    mcp_servers: [{ name: "argus", status: "connected", source: "sdk" }],
    skills: [],
    slash_commands: [],
    agents: ["general-purpose", "Explore"],
  }),

  // an Explore sub-agent, in the foreground
  use(700, A, "Agent", {
    subagent_type: "Explore",
    description: "Survey EV battery suppliers",
    prompt: "List the largest EV battery suppliers by 2026 capacity, with sources.",
  }),
  sys(720, "task_started", {
    task_id: "task_explore",
    tool_use_id: A,
    description: "Survey EV battery suppliers",
    subagent_type: "Explore",
    task_type: "local_agent",
  }),
  use(1300, "toolu_s1", "WebSearch", { query: "largest EV battery makers 2026 capacity" }, A),
  result(
    2100,
    "toolu_s1",
    "Links: ...",
    search("largest EV battery makers 2026 capacity", [
      ["SNE Research: EV battery market share 2026", "https://www.sneresearch.com/en/insight/release_view/2026"],
      ["CATL annual report", "https://www.catl.com/en/investor/report/"],
      ["BYD battery capacity", "https://www.byd.com/en/news/battery"],
    ]),
    A,
  ),
  use(
    2600,
    "toolu_f1",
    "WebFetch",
    { url: "https://www.sneresearch.com/en/insight/release_view/2026", prompt: "Market shares" },
    A,
  ),
  result(
    3600,
    "toolu_f1",
    "CATL 37.9%, BYD 17.2%, LG Energy Solution 10.8%, CALB 4.9%, SK On 4.4%.",
    {
      url: "https://www.sneresearch.com/en/insight/release_view/2026",
      code: 200,
      bytes: 48211,
      result: "CATL 37.9%, BYD 17.2%, LG Energy Solution 10.8%, CALB 4.9%, SK On 4.4%.",
      durationMs: 880,
    },
    A,
  ),
  sys(3700, "task_progress", {
    task_id: "task_explore",
    tool_use_id: A,
    description: "Survey EV battery suppliers",
    usage: { total_tokens: 8200, tool_uses: 2, duration_ms: 3000 },
    last_tool_name: "WebFetch",
    summary: "Read SNE Research market shares",
  }),

  // ...which starts a nested sub-agent of its own
  use(
    4200,
    N,
    "Agent",
    {
      subagent_type: "general-purpose",
      description: "Check CATL capacity plans",
      prompt: "Find CATL's announced 2026 capacity.",
    },
    A,
  ),
  sys(4220, "task_started", {
    task_id: "task_nested",
    tool_use_id: N,
    description: "Check CATL capacity plans",
    subagent_type: "general-purpose",
    task_type: "local_agent",
    parent_task_id: "task_explore",
    spawn_depth: 2,
  }),
  use(4800, "toolu_s2", "WebSearch", { query: "CATL 2026 production capacity GWh" }, N),
  result(
    5600,
    "toolu_s2",
    "Links: ...",
    search("CATL 2026 production capacity GWh", [
      ["CATL capacity expansion", "https://www.reuters.com/business/autos/catl-capacity-2026"],
    ]),
    N,
  ),
  result(
    6400,
    N,
    "CATL targets about 800 GWh of capacity in 2026.",
    agentDone("CATL targets about 800 GWh of capacity in 2026.", 5400, 1, 2100),
    A,
  ),
  sys(6420, "task_notification", {
    task_id: "task_nested",
    tool_use_id: N,
    status: "completed",
    output_file: "",
    summary: "CATL targets about 800 GWh in 2026",
    usage: { total_tokens: 5400, tool_uses: 1, duration_ms: 2100 },
  }),
  result(
    7200,
    A,
    "CATL leads with 37.9%, then BYD and LGES.",
    agentDone("CATL leads with 37.9%, then BYD (17.2%) and LG Energy Solution (10.8%).", 16400, 4, 6400),
  ),
  sys(7220, "task_notification", {
    task_id: "task_explore",
    tool_use_id: A,
    status: "completed",
    output_file: "",
    summary: "CATL leads; BYD and LGES follow",
    usage: { total_tokens: 16400, tool_uses: 4, duration_ms: 6400 },
  }),

  // a background sub-agent: the call returns at once, the work carries on
  use(7800, B, "Agent", {
    subagent_type: "general-purpose",
    description: "Track cobalt price outlook",
    prompt: "Track cobalt price forecasts for 2026-27.",
    run_in_background: true,
  }),
  sys(7820, "task_started", {
    task_id: "task_bg",
    tool_use_id: B,
    description: "Track cobalt price outlook",
    subagent_type: "general-purpose",
    task_type: "local_agent",
    is_backgrounded: true,
  }),
  result(7900, B, "Async agent launched successfully.", {
    status: "async_launched",
    agentId: "bg1",
    description: "Track cobalt price outlook",
    prompt: "",
    outputFile: "/tmp/bg1.output",
  }),
  use(9000, "toolu_s3", "WebSearch", { query: "cobalt price forecast 2026 2027" }, B),
  result(
    10400,
    "toolu_s3",
    "Links: ...",
    search("cobalt price forecast 2026 2027", [
      ["Fastmarkets cobalt outlook", "https://www.fastmarkets.com/insights/cobalt-outlook-2026"],
      ["IEA critical minerals", "https://www.iea.org/reports/global-critical-minerals-outlook-2026"],
    ]),
    B,
  ),
  sys(10500, "task_progress", {
    task_id: "task_bg",
    tool_use_id: B,
    description: "Track cobalt price outlook",
    usage: { total_tokens: 4100, tool_uses: 1, duration_ms: 2600 },
    last_tool_name: "WebSearch",
    summary: "Found two outlooks",
  }),
  use(
    13000,
    "toolu_f2",
    "WebFetch",
    { url: "https://www.fastmarkets.com/insights/cobalt-outlook-2026", prompt: "Forecast" },
    B,
  ),
  result(48000, "toolu_f2", "Prices recover modestly to about $16/lb by 2027 as DRC export quotas bite.", undefined, B),
  sys(48100, "task_notification", {
    task_id: "task_bg",
    tool_use_id: B,
    status: "completed",
    output_file: "/tmp/bg1.output",
    summary: "Cobalt recovers to about $16/lb by 2027",
    usage: { total_tokens: 9300, tool_uses: 2, duration_ms: 11200 },
  }),

  assistant(48800, [
    {
      type: "text",
      text: "CATL leads EV battery supply with 37.9% of the market, ahead of BYD (17.2%) and LG Energy Solution (10.8%); CATL targets about 800 GWh in 2026. Cobalt should recover modestly to about $16/lb by 2027.",
    },
  ]),
  {
    type: "result",
    subtype: "success",
    is_error: false,
    result:
      "CATL leads EV battery supply with 37.9% of the market, ahead of BYD (17.2%) and LG Energy Solution (10.8%); CATL targets about 800 GWh in 2026. Cobalt should recover modestly to about $16/lb by 2027.",
    total_cost_usd: 0.21,
    usage: { output_tokens: 420 },
    _t: 48900,
  },
];

const out = join(import.meta.dirname, "../fixtures/sessions/subagents.jsonl");
writeFileSync(out, `${events.map((e, i) => JSON.stringify({ ...e, seq: i + 1 })).join("\n")}\n`);
console.log(`wrote ${events.length} events to ${out}`);
