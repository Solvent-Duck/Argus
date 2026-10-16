// Writes fixtures/sessions/consult.jsonl: a hand-built (not recorded) one-turn session for the fake runtime.
// The agent searches, then asks its teammate Researcher with `consult_agent` and answers from the reply. The
// fake runtime really asks Researcher; the question names the `subagents` recording, so Researcher plays that
// one to answer, and its answer replaces the placeholder result recorded here.
// Run with `node scripts/make-consult-fixture.ts`.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

type Ev = Record<string, unknown>;
const SESSION = "2026-10-16T12-00-00";
let msg = 0;

const assistant = (t: number, content: unknown[]): Ev => ({
  type: "assistant",
  parent_tool_use_id: null,
  message: { id: `msg_${++msg}`, role: "assistant", content, usage: { input_tokens: 900, output_tokens: 60 } },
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

const ANSWER =
  "Researcher says CATL leads EV battery supply with 37.9% of the market, ahead of BYD and LG Energy Solution, and cobalt should recover to about $16/lb by 2027. Put together: supply is concentrated in China and input costs are stabilising.";

const events: Ev[] = [
  {
    type: "argus",
    subtype: "header",
    version: 2,
    session: SESSION,
    created: "2026-10-16T12:00:00.000Z",
    runtime: "sdk",
    _t: 0,
  },
  {
    type: "argus",
    subtype: "turn",
    turn: 1,
    text: "consult: ask Researcher who supplies EV batteries, then sum it up",
    priority: "next",
    _t: 2,
  },
  {
    type: "system",
    subtype: "init",
    model: "claude-opus-5-5",
    session_id: "sdk-consult-1",
    permissionMode: "default",
    tools: ["WebSearch", "WebFetch", "Read", "mcp__argus__consult_agent"],
    mcp_servers: [{ name: "argus", status: "connected", source: "sdk" }],
    skills: [],
    slash_commands: [],
    agents: [],
    _t: 120,
  },
  assistant(600, [{ type: "text", text: "Researcher is better placed to survey suppliers, so I'll ask them." }]),
  use(900, "toolu_consult_1", "mcp__argus__consult_agent", {
    agent: "Researcher",
    question: "Who are the largest EV battery suppliers, and where are cobalt prices heading? (subagents)",
  }),
  // replaced by Researcher's live answer when the fake runtime plays this
  result(1200, "toolu_consult_1", "(recorded answer)"),
  assistant(1800, [{ type: "text", text: ANSWER }]),
  {
    type: "result",
    subtype: "success",
    is_error: false,
    result: ANSWER,
    total_cost_usd: 0.04,
    usage: { output_tokens: 120 },
    _t: 1900,
  },
];

const out = join(import.meta.dirname, "../fixtures/sessions/consult.jsonl");
writeFileSync(out, `${events.map((e, i) => JSON.stringify({ ...e, seq: i + 1 })).join("\n")}\n`);
console.log(`wrote ${events.length} events to ${out}`);
