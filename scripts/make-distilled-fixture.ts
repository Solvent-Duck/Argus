// Writes fixtures/runs/distilled.jsonl: a hand-built recording of a research turn that ended without a deliverable,
// followed by the `argus/deliverable` event the bridge's distiller records for it (here written by hand, so no
// model is called). Opened as a saved recording, it shows how a distilled deliverable is labelled.
// Run with `node scripts/make-distilled-fixture.ts`.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

type Ev = Record<string, unknown>;
const SRC = "https://homehealthreport.example/market-2026";
const ANSWER =
  "The US home health market is about $146B in 2026 and has grown roughly 8% a year since 2022, from $107B. Growth is led by Medicare Advantage plans moving care into the home; the main risk is a proposed 2027 cut to home health payment rates.";
let msg = 0;
const assistant = (t: number, content: unknown[]): Ev => ({
  type: "assistant",
  parent_tool_use_id: null,
  message: { id: `msg_${++msg}`, role: "assistant", content, usage: { input_tokens: 1200, output_tokens: 90 } },
  _t: t,
});

const events: Ev[] = [
  {
    type: "argus",
    subtype: "header",
    version: 2,
    session: "2026-10-17T16-00-00",
    created: "2026-10-17T16:00:00.000Z",
    runtime: "sdk",
    _t: 0,
  },
  {
    type: "argus",
    subtype: "turn",
    turn: 1,
    text: "How big is the US home health market, and how fast is it growing?",
    priority: "next",
    _t: 2,
  },
  {
    type: "system",
    subtype: "init",
    model: "claude-opus-5-5",
    session_id: "sdk-distilled-1",
    permissionMode: "default",
    tools: ["WebSearch", "WebFetch"],
    mcp_servers: [],
    skills: [],
    slash_commands: [],
    agents: [],
    _t: 100,
  },
  assistant(600, [
    { type: "tool_use", id: "toolu_f1", name: "WebFetch", input: { url: SRC, prompt: "Market size and growth" } },
  ]),
  {
    type: "user",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_f1",
          content: "Home health market report 2026\n$146B in 2026, up from $107B in 2022.",
        },
      ],
    },
    tool_use_result: { url: SRC, code: 200, bytes: 18000, result: "Home health market report 2026", durationMs: 700 },
    _t: 1800,
  },
  assistant(2600, [{ type: "text", text: ANSWER }]),
  {
    type: "result",
    subtype: "success",
    is_error: false,
    result: ANSWER,
    total_cost_usd: 0.05,
    usage: { output_tokens: 180 },
    _t: 2700,
  },
  {
    type: "argus",
    subtype: "deliverable",
    id: "distilled-1",
    origin: "distilled",
    data: {
      worth: true,
      title: "US home health market size",
      preset: "research",
      bottom_line: { line: "About $146B in 2026, growing roughly 8% a year since 2022" },
      steps: ["Read the 2026 market report", "Compare 2022 and 2026", "Note the risks"],
      views: [
        {
          title: "Home health grew about 8% a year",
          intent: "trend",
          fields: [
            { name: "year", type: "temporal" },
            { name: "market", type: "quantitative", unit: "$B" },
          ],
          rows: [
            { year: 2022, market: 107, ref: SRC },
            { year: 2023, market: 116, ref: SRC },
            { year: 2024, market: 125, ref: SRC },
            { year: 2025, market: 135, ref: SRC },
            { year: 2026, market: 146, ref: SRC },
          ],
        },
      ],
      findings: [{ severity: "medium", statement: "A proposed 2027 cut to home health payment rates", area: "Policy" }],
    },
    _t: 6200,
  },
];

const out = join(import.meta.dirname, "../fixtures/runs/distilled.jsonl");
writeFileSync(out, `${events.map((e, i) => JSON.stringify({ ...e, seq: i + 1 })).join("\n")}\n`);
console.log(`wrote ${events.length} events to ${out}`);
