// Deterministic synthetic sessions, for performance checks and layout tests at sizes no fixture has.

import type { AgentEvent } from "./events.ts";
import { CONSULT_TOOL } from "./tools.ts";

/** mulberry32: a tiny seeded PRNG, so the same options always produce the same run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SyntheticOptions {
  turns?: number;
  /** tool calls per turn, roughly */
  callsPerTurn?: number;
  seed?: number;
}

/** A multi-turn session touching every kind of card: searches, reads, shell, edits, MCP, todos, sub-agents, questions. */
export function syntheticSession({ turns = 8, callsPerTurn = 30, seed = 7 }: SyntheticOptions = {}): AgentEvent[] {
  const rand = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const out: AgentEvent[] = [];
  let t = 0;
  let id = 0;
  const step = () => {
    t += 40 + Math.floor(rand() * 400);
    return t;
  };
  const use = (name: string, input: Record<string, unknown>, parent: string | null = null) => {
    const tid = `toolu_syn_${++id}`;
    out.push({
      type: "assistant",
      parent_tool_use_id: parent,
      message: { content: [{ type: "tool_use", id: tid, name, input }] },
      _t: step(),
    });
    return tid;
  };
  const result = (tid: string, content: string, structured?: unknown, parent: string | null = null, isError = false) =>
    out.push({
      type: "user",
      parent_tool_use_id: parent,
      tool_use_result: structured,
      message: { content: [{ type: "tool_result", tool_use_id: tid, content, is_error: isError }] },
      _t: step(),
    });

  out.push({
    type: "argus",
    subtype: "header",
    version: 2,
    session: `synthetic-${seed}`,
    created: "2026-01-01T00:00:00.000Z",
    _t: 0,
  });
  out.push({
    type: "system",
    subtype: "init",
    model: "synthetic",
    tools: [],
    mcp_servers: [{ name: "docs", status: "connected", source: "user" }],
    _t: 1,
  });
  const domains = ["eia.gov", "iea.org", "reuters.com", "ft.com", "bloomberg.com", "opec.org", "sec.gov", "wsj.com"];
  for (let turn = 1; turn <= turns; turn++) {
    out.push({ type: "argus", subtype: "turn", turn, text: `Synthetic question ${turn}`, _t: step() });
    let calls = 0;
    while (calls < callsPerTurn) {
      const kind = pick([
        "search",
        "search",
        "fetch",
        "fetch",
        "bash",
        "edit",
        "mcp",
        "todo",
        "agent",
        "ask",
        "consult",
      ] as const);
      calls++;
      if (kind === "search") {
        const tid = use("WebSearch", { query: `query ${turn}.${calls}` });
        const content = Array.from({ length: 6 }, (_, i) => ({
          title: `Result ${i}`,
          url: `https://${pick(domains)}/${turn}/${calls}/${i}`,
        }));
        result(tid, "results", { query: "", results: [{ tool_use_id: tid, content }], durationSeconds: 1 });
      } else if (kind === "fetch") {
        const url = `https://${pick(domains)}/${turn}/${calls}/${Math.floor(rand() * 6)}`;
        const tid = use("WebFetch", { url, prompt: "summarize" });
        result(tid, `Page text for ${url}. `.repeat(4), {
          url,
          code: 200,
          bytes: 1000,
          result: `Summary of ${url}`,
          durationMs: 300,
        });
      } else if (kind === "bash") {
        const tid = use("Bash", { command: `python3 -c "print(${calls})"`, description: `Compute step ${calls}` });
        result(tid, String(calls), { stdout: String(calls), stderr: "", interrupted: false });
      } else if (kind === "edit") {
        const tid = use("Edit", { file_path: `/work/notes-${turn}.md`, old_string: "a", new_string: "b" });
        result(tid, "ok", { filePath: `/work/notes-${turn}.md`, structuredPatch: [{ lines: ["-a", "+b", "+c"] }] });
      } else if (kind === "mcp") {
        const tid = use("mcp__docs__search_docs", { query: `topic ${calls}` });
        result(tid, `3 documents about topic ${calls}`);
      } else if (kind === "todo") {
        const todos = [1, 2, 3].map((i) => ({
          content: `Step ${i}`,
          status: i <= calls % 4 ? "completed" : "pending",
          activeForm: "",
        }));
        const tid = use("TodoWrite", { todos });
        result(tid, "ok", { oldTodos: [], newTodos: todos });
      } else if (kind === "consult") {
        const tid = use(CONSULT_TOOL, { agent: "analyst", question: `Can you check the numbers for step ${calls}?` });
        result(tid, `The numbers for step ${calls} hold up.`);
      } else if (kind === "agent") {
        const tid = use("Agent", {
          description: `Research thread ${calls}`,
          prompt: "Look into it",
          subagent_type: "general-purpose",
        });
        for (let k = 0; k < 3; k++) {
          const inner = use("WebSearch", { query: `sub ${calls}.${k}` }, tid);
          result(
            inner,
            "results",
            {
              results: [
                { tool_use_id: inner, content: [{ title: "Sub", url: `https://${pick(domains)}/sub/${calls}/${k}` }] },
              ],
            },
            tid,
          );
        }
        result(tid, `Findings for thread ${calls}`, { status: "completed" });
      } else {
        const q = {
          question: `Which option for step ${calls}?`,
          header: "Option",
          multiSelect: false,
          options: [{ label: "A" }, { label: "B" }],
        };
        const tid = use("AskUserQuestion", { questions: [q] });
        out.push({
          type: "argus",
          subtype: "control_request",
          id: `c${id}`,
          kind: "question",
          tool: "AskUserQuestion",
          tool_use_id: tid,
          input: { questions: [q] },
          _t: step(),
        });
        out.push({
          type: "argus",
          subtype: "control_response",
          id: `c${id}`,
          response: { kind: "question", answers: { [q.question]: "B" } },
          _t: step(),
        });
        result(tid, "User answered: B", { questions: [q], answers: { [q.question]: "B" } });
      }
    }
    out.push({
      type: "assistant",
      parent_tool_use_id: null,
      message: { content: [{ type: "text", text: `Answer for turn ${turn}.` }] },
      _t: step(),
    });
    out.push({
      type: "result",
      subtype: "success",
      result: `Answer for turn ${turn}.`,
      total_cost_usd: 0.01 * turn,
      _t: step(),
    });
  }
  return out;
}
