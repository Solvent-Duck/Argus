// Writes fixtures/sessions/toolkit-setup.jsonl: a hand-built (not recorded) two-turn session for the fake runtime.
// Turn 1 calls a Linear MCP tool, which asks for input through a form elicitation first. Turn 2 is `/setup`: the
// agent lists its capabilities and saves a toolkit (after the user approves), and the Linear card from turn 1
// redraws with it. Run with `node scripts/make-toolkit-fixture.ts`.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

const SESSION = "2026-10-15T20-00-00";
const tools = [
  "WebSearch",
  "WebFetch",
  "Read",
  "Skill",
  "mcp__linear__search_issues",
  "mcp__linear__create_issue",
  "mcp__argus__present_bar",
  "mcp__argus__declare_claim",
  "mcp__argus__cite_figure",
  "mcp__argus__list_capabilities",
  "mcp__argus__save_toolkit",
];
const init = (t: number) => ({
  type: "system",
  subtype: "init",
  model: "claude-sonnet-5-5",
  session_id: "sdk-toolkit-1",
  permissionMode: "default",
  tools,
  mcp_servers: [
    { name: "argus", status: "connected", source: "sdk" },
    { name: "linear", status: "connected", source: "user" },
    { name: "claude.ai Gmail", status: "needs-auth", source: "claudeai" },
  ],
  skills: ["argus:setup", "pdf"],
  slash_commands: ["argus:setup", "pdf", "compact"],
  agents: ["general-purpose", "Explore"],
  plugins: [{ name: "argus", path: "packages/bridge/plugin" }],
  _t: t,
});
const assistant = (t: number, id: string, content: unknown[]) => ({
  type: "assistant",
  parent_tool_use_id: null,
  message: { id, role: "assistant", content, usage: { input_tokens: 1200, output_tokens: 80 } },
  _t: t,
});
const result = (t: number, id: string, text: string, structured?: unknown) => ({
  type: "user",
  parent_tool_use_id: null,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
  ...(structured !== undefined ? { tool_use_result: structured } : {}),
  _t: t,
});
const done = (t: number, text: string) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  result: text,
  total_cost_usd: 0.012,
  usage: { output_tokens: 160 },
  _t: t,
});

const issues = {
  count: 2,
  issues: [
    {
      identifier: "ENG-412",
      title: "Login fails with SSO",
      state: "In Progress",
      url: "https://linear.app/acme/issue/ENG-412",
    },
    {
      identifier: "ENG-398",
      title: "Session expires early",
      state: "Todo",
      url: "https://linear.app/acme/issue/ENG-398",
    },
  ],
};
const ENTRIES = [
  {
    match: "mcp__linear__*",
    kind: "resource",
    icon: "ticket",
    label: "Linear · {input.query}",
    summary: "{result.count} issues · first {result.issues[0].identifier}",
    links: { urls: ["result.issues[0].url"], files: [] },
    readOnly: true,
  },
  {
    match: "mcp__linear__create_issue",
    kind: "effect",
    icon: "ticket",
    label: "New issue · {input.title}",
    summary: "{result.identifier}",
    links: { urls: ["result.url"], files: [] },
  },
  { match: "skill:pdf", kind: "integration", icon: "doc", label: "PDF tools" },
];
const capabilities = {
  model: "claude-sonnet-5-5",
  mcpServers: [
    {
      name: "linear",
      status: "connected",
      source: "user",
      tools: [{ name: "search_issues", annotations: { readOnly: true } }, { name: "create_issue" }],
    },
  ],
  skills: ["argus:setup", "pdf"],
  toolkit: { entries: [], files: [] },
  uncovered: ["mcp__linear__search_issues", "mcp__linear__create_issue", "skill:pdf"],
};

const events: Record<string, unknown>[] = [
  {
    type: "argus",
    subtype: "header",
    version: 2,
    session: SESSION,
    created: "2026-10-15T20:00:00.000Z",
    runtime: "sdk",
    _t: 0,
  },
  { type: "argus", subtype: "toolkit", entries: [], files: [], _t: 1 },
  {
    type: "argus",
    subtype: "turn",
    turn: 1,
    text: "toolkit-setup: find the open login bugs in Linear",
    priority: "next",
    _t: 2,
  },
  init(150),
  assistant(900, "msg_1", [
    { type: "tool_use", id: "toolu_lin1", name: "mcp__linear__search_issues", input: { query: "login" } },
  ]),
  {
    type: "argus",
    subtype: "control_request",
    id: "c1",
    kind: "elicitation",
    meta: {
      serverName: "linear",
      message: "Which team's issues should I search?",
      mode: "form",
      requestedSchema: {
        type: "object",
        properties: {
          team: { type: "string", title: "Team", enum: ["ENG", "DESIGN"], enumNames: ["Engineering", "Design"] },
          includeClosed: { type: "boolean", title: "Include closed issues", default: false },
          limit: { type: "integer", title: "At most", minimum: 1, maximum: 50, default: 10 },
        },
        required: ["team"],
      },
    },
    _t: 950,
  },
  {
    type: "argus",
    subtype: "control_response",
    id: "c1",
    response: { kind: "elicitation", action: "accept", content: { team: "ENG", includeClosed: false, limit: 10 } },
    _t: 4000,
  },
  result(4300, "toolu_lin1", JSON.stringify(issues)),
  assistant(5200, "msg_2", [
    {
      type: "text",
      text: "Two open login bugs in Engineering: **ENG-412** (login fails with SSO, in progress) and **ENG-398** (sessions expire early, todo).",
    },
  ]),
  done(
    5300,
    "Two open login bugs in Engineering: **ENG-412** (login fails with SSO, in progress) and **ENG-398** (sessions expire early, todo).",
  ),
  { type: "argus", subtype: "turn", turn: 2, text: "/setup", priority: "next", _t: 9000 },
  init(9100),
  assistant(9600, "msg_3", [{ type: "tool_use", id: "toolu_sk1", name: "Skill", input: { skill: "argus:setup" } }]),
  result(9700, "toolu_sk1", "Launching skill: argus:setup", { success: true, commandName: "argus:setup" }),
  assistant(10400, "msg_4", [{ type: "tool_use", id: "toolu_cap1", name: "mcp__argus__list_capabilities", input: {} }]),
  result(10500, "toolu_cap1", JSON.stringify(capabilities)),
  assistant(13800, "msg_5", [
    { type: "tool_use", id: "toolu_tk1", name: "mcp__argus__save_toolkit", input: { entries: ENTRIES } },
  ]),
  {
    type: "argus",
    subtype: "control_request",
    id: "c2",
    kind: "permission",
    tool: "mcp__argus__save_toolkit",
    tool_use_id: "toolu_tk1",
    input: { entries: ENTRIES },
    meta: { mcpServer: { name: "argus", source: "sdk" }, canAlwaysAllow: false },
    _t: 13850,
  },
  {
    type: "argus",
    subtype: "control_response",
    id: "c2",
    response: { kind: "permission", behavior: "allow" },
    _t: 16000,
  },
  result(
    16100,
    "toolu_tk1",
    "Saved 3 entries (3 in the toolkit) to ~/.argus/toolkit.json. The canvas now draws those tools with them.",
  ),
  { type: "argus", subtype: "toolkit", entries: ENTRIES, files: ["~/.argus/toolkit.json"], _t: 16120 },
  assistant(17000, "msg_6", [
    {
      type: "text",
      text: "Linear calls now show as tickets with the issue count, and creating an issue is marked as a change. The PDF skill gets a document icon. The Gmail connector still needs sign-in, so it keeps the default look.",
    },
  ]),
  done(
    17100,
    "Linear calls now show as tickets with the issue count, and creating an issue is marked as a change. The PDF skill gets a document icon. The Gmail connector still needs sign-in, so it keeps the default look.",
  ),
];

const out = join(import.meta.dirname, "../fixtures/sessions/toolkit-setup.jsonl");
writeFileSync(out, `${events.map((e, i) => JSON.stringify({ ...e, seq: i + 1 })).join("\n")}\n`);
console.log(`wrote ${events.length} events to ${out}`);
