// Builds the glance eval's inputs from tasks.ts: for each Board, three multi-agent recordings of the same work (text
// only; a deliverable with its steps and bottom line but no views; the full deliverable with views and objects), plus
// the questions a reader should answer from the Board and their answers.
// Every recording is replayed through @argus/core before it is written, to check each agent ends in the state its
// task says (done, working or waiting) and, with deliverables, that every view and object was accepted.
// Run with `node scripts/glance/build.ts [out dir]` (default eval-results/glance/inputs).

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { apply, freshState } from "@argus/core";
import { BOARDS, type Board, type StepStatus, type TaskSpec } from "./tasks.ts";

export type Condition = "text" | "outline" | "deliverable";
export const CONDITIONS: Condition[] = ["text", "outline", "deliverable"];
export const CONDITION_LABEL: Record<Condition, string> = {
  text: "Text only",
  outline: "Steps and bottom line",
  deliverable: "With views",
};

type Ev = Record<string, unknown>;
/** The Board is photographed at the end of the recording. */
export const END = 60_000;

export interface Question {
  id: string;
  kind: "needs-you" | "blocked" | "verdict" | "progress" | "fact" | "chart";
  agent?: string;
  text: string;
  options: string[];
  answer: string;
}

const NOT_SHOWN = "Not shown";
const VERDICT_LABEL = { go: "Go", hold: "Hold", "no-go": "No-go" } as const;

// ---------- recordings ----------

export function recording(board: Board, cond: Condition): Ev[] {
  const events: Ev[] = [
    {
      type: "argus",
      subtype: "header",
      version: 2,
      session: `glance-${board.id}-${cond}`,
      created: "2026-10-19T09:00:00.000Z",
      runtime: "sdk",
      _t: 0,
    },
    {
      type: "argus",
      subtype: "roster",
      agents: board.agents.map((a) => ({ id: a.id, name: a.name, role: a.role, instructions: "", color: a.color })),
      _t: 0,
    },
  ];
  board.agents.forEach((a, i) => {
    events.push(...agentEvents(a, i, cond));
  });
  events.sort((x, y) => (x._t as number) - (y._t as number));
  return events.map((e, i) => ({ ...e, seq: i + 1 }));
}

function agentEvents(a: TaskSpec, index: number, cond: Condition): Ev[] {
  const out: Ev[] = [];
  const D = cond !== "text";
  const views = cond === "deliverable";
  let msg = 0;
  let tool = 0;
  const tag = <T extends Ev>(e: T): T => ({ ...e, agent: a.id });
  const say = (t: number, content: unknown[]) =>
    out.push(
      tag({
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          id: `msg_${a.id}_${++msg}`,
          role: "assistant",
          content,
          usage: { input_tokens: 1500, output_tokens: 90 },
        },
        _t: t,
      }),
    );
  const call = (t: number, name: string, input: Ev): string => {
    const id = `toolu_${a.id}_${++tool}`;
    say(t, [{ type: "tool_use", id, name, input }]);
    return id;
  };
  const done = (t: number, id: string, text: string, structured?: unknown) =>
    out.push(
      tag({
        type: "user",
        parent_tool_use_id: null,
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
        ...(structured !== undefined ? { tool_use_result: structured } : {}),
        _t: t,
      }),
    );
  const argus = (t: number, name: string, input: Ev) => done(t + 40, call(t, `mcp__argus__${name}`, input), "Done.");

  const start = 200 + index * 700;
  // a finished agent ends well before the snapshot; the others are still going at it
  const stop = a.state === "done" ? 40_000 + index * 2_500 : END - 1_000;
  let t = start;
  const step = () => (t += 1_800);

  out.push(tag({ type: "argus", subtype: "turn", turn: 1, text: a.prompt, priority: "next", _t: t }));
  out.push(
    tag({
      type: "system",
      subtype: "init",
      model: "claude-opus-5-5",
      session_id: `sdk-${a.id}`,
      permissionMode: "default",
      tools: ["WebSearch", "WebFetch", "Read", "AskUserQuestion"],
      mcp_servers: [{ name: "argus", status: "connected", source: "sdk" }],
      skills: [],
      slash_commands: [],
      agents: [],
      _t: t + 100,
    }),
  );
  step();
  if (D) argus(t, "begin_task", { id: a.id, title: a.title, outline: a.outline });

  // the research both conditions share
  if (a.sources.length) {
    step();
    const q = call(t, "WebSearch", { query: a.prompt });
    step();
    done(t, q, "Links: ...", {
      query: a.prompt,
      results: [{ tool_use_id: "x", content: a.sources.map((s) => ({ title: s.title, url: s.url })) }],
      durationSeconds: 1.2,
    });
    for (const s of a.sources) {
      step();
      const f = call(t, "WebFetch", { url: s.url, prompt: "Key facts" });
      step();
      done(t, f, s.text, { url: s.url, code: 200, bytes: 24_000, result: s.text, durationMs: 800 });
    }
  }
  const [first, ...rest] = a.thoughts;
  if (first && (a.state === "done" || rest.length)) {
    step();
    say(t, [{ type: "text", text: first }]);
  }
  if (D) {
    const doing = Object.keys(a.steps)[0];
    if (doing) {
      step();
      argus(t, "update_task", { id: a.id, steps: { [doing]: "doing" } });
    }
    for (const p of views ? a.present : []) {
      step();
      argus(t, p.tool, { ...p.input, deliverable: a.id });
    }
    step();
    argus(t, "update_task", {
      id: a.id,
      steps: Object.fromEntries(
        Object.entries(a.steps).map(([k, v]) => [k, typeof v === "string" ? v : { status: v.status, note: v.note }]),
      ),
      ...(a.bottom ? { bottom_line: a.bottom } : {}),
      ...(views && a.lead ? { lead: a.lead } : {}),
    });
  }
  if (t >= stop - 3_000) throw new Error(`${a.id}: too many events to fit before ${stop}ms`);

  // where the snapshot finds it
  const last = a.state === "done" ? (rest.at(-1) ?? null) : (rest.at(-1) ?? first ?? null);
  if (a.state === "done") {
    if (last) say(stop - 2_000, [{ type: "text", text: last }]);
    say(stop - 600, [{ type: "text", text: a.answer ?? "" }]);
    out.push(
      tag({
        type: "result",
        subtype: "success",
        is_error: false,
        result: a.answer ?? "",
        total_cost_usd: 0.12,
        usage: { output_tokens: 600 },
        _t: stop,
      }),
    );
  } else {
    // the latest thought is still fresh when the Board is photographed, so the text-only Board shows it too
    if (last) say(END - 3_000, [{ type: "text", text: last }]);
    if (a.state === "working") {
      call(stop, "WebFetch", { url: a.sources[0]?.url ?? "https://example.com/", prompt: "More detail" });
    } else if (a.ask) {
      const input = {
        questions: [
          {
            question: a.ask.question,
            header: "Question",
            options: a.ask.options.map((label) => ({ label, description: "" })),
            multiSelect: false,
          },
        ],
      };
      const id = call(stop, "AskUserQuestion", input);
      out.push(
        tag({
          type: "argus",
          subtype: "control_request",
          id: `${a.id}.c1`,
          kind: "question",
          tool: "AskUserQuestion",
          tool_use_id: id,
          input,
          meta: { canAlwaysAllow: false },
          _t: stop + 50,
        }),
      );
    }
  }
  return out;
}

// ---------- questions ----------

/** Deterministic shuffle (mulberry32 seeded from the question id), so option order never gives the answer away. */
function shuffle<T>(xs: T[], seed: string): T[] {
  let h = 1779033703;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 3432918353);
  const rand = () => {
    h = Math.imul(h ^ (h >>> 15), h | 1);
    h ^= h + Math.imul(h ^ (h >>> 7), h | 61);
    return ((h ^ (h >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const statusOf = (v: StepStatus | { status: StepStatus }) => (typeof v === "string" ? v : v.status);

export function progressOf(a: TaskSpec): string {
  if (a.state === "done") return "Finished";
  const done = Object.values(a.steps).filter((v) => statusOf(v) === "done").length;
  const r = done / a.outline.length;
  // keep tasks clear of the boundaries: a third of the way is not obviously either side
  if (Math.abs(r - 0.35) < 0.05 || Math.abs(r - 0.7) < 0.05)
    throw new Error(`${a.id}: ${done} of ${a.outline.length} steps done is too close to a progress boundary`);
  return r < 0.35 ? "Just started" : r < 0.7 ? "About halfway" : "Nearly done";
}

export function questions(board: Board): Question[] {
  const names = board.agents.map((a) => a.name);
  const waiting = board.agents.find((a) => a.state === "waiting");
  const blocked = board.agents.find((a) => Object.values(a.steps).some((v) => statusOf(v) === "blocked"));
  const qs: Question[] = [
    {
      id: `${board.id}.needs-you`,
      kind: "needs-you",
      text: "Which agent is waiting for an answer from you?",
      options: [...shuffle(names, `${board.id}.needs-you`), "None"],
      answer: waiting?.name ?? "None",
    },
    {
      id: `${board.id}.blocked`,
      kind: "blocked",
      text: "Which agent is blocked on something other than you (for example, missing documents)?",
      options: [...shuffle(names, `${board.id}.blocked`), "None"],
      answer: blocked?.name ?? "None",
    },
  ];
  for (const a of board.agents) {
    if (a.verdict)
      qs.push({
        id: `${board.id}.${a.id}.verdict`,
        kind: "verdict",
        agent: a.id,
        text: `What is ${a.name}'s current recommendation?`,
        options: ["Go", "Hold", "No-go", NOT_SHOWN],
        answer: VERDICT_LABEL[a.verdict],
      });
    qs.push({
      id: `${board.id}.${a.id}.progress`,
      kind: "progress",
      agent: a.id,
      text: `How far along is ${a.name}?`,
      options: ["Just started", "About halfway", "Nearly done", "Finished", NOT_SHOWN],
      answer: progressOf(a),
    });
    qs.push({
      id: `${board.id}.${a.id}.fact`,
      kind: "fact",
      agent: a.id,
      text: a.fact.q,
      options: [...shuffle([a.fact.a, ...a.fact.wrong], `${board.id}.${a.id}.fact`), NOT_SHOWN],
      answer: a.fact.a,
    });
    // only the agent's lead view shows the answer: not its steps, bottom line, thoughts or answer
    if (a.chart)
      qs.push({
        id: `${board.id}.${a.id}.chart`,
        kind: "chart",
        agent: a.id,
        text: a.chart.q,
        options: [...shuffle([a.chart.a, ...a.chart.wrong], `${board.id}.${a.id}.chart`), NOT_SHOWN],
        answer: a.chart.a,
      });
  }
  return qs;
}

// ---------- self-check ----------

/** Replays each agent's events through core and checks it ends where its task says. */
export function check(board: Board, cond: Condition, events: Ev[]): void {
  for (const a of board.agents) {
    // a chart question must be answerable from the view alone
    if (a.chart) {
      const said = [
        a.prompt,
        a.title,
        ...a.thoughts,
        a.bottom?.line ?? "",
        a.answer ?? "",
        a.ask?.question ?? "",
        // step names are left out: they name categories (all of them), not the value the view shows
        ...Object.values(a.steps).map((v) => (typeof v === "string" ? "" : v.note)),
      ].join("\n");
      const word = a.chart.a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(^|\\W)${word}(\\W|$)`, "i").test(said))
        throw new Error(`${board.id}/${a.id}: the chart answer "${a.chart.a}" also appears in what the agent says`);
    }
    const S = freshState();
    for (const ev of events) if (ev.agent === a.id) apply(S, ev as never);
    const pending = [...S.controls.values()].some((c) => c.status === "pending");
    const ok =
      a.state === "done"
        ? S.phase === "done"
        : a.state === "waiting"
          ? pending
          : S.phase !== "done" && !pending && S.turns === 1;
    if (!ok) throw new Error(`${board.id}/${cond}/${a.id}: expected ${a.state}, got phase ${S.phase}`);
    if (cond !== "text") {
      const d = S.deliverables[0];
      if (!d) throw new Error(`${board.id}/${a.id}: no deliverable`);
      const want = cond === "deliverable" ? a.present.length : 0;
      if (d.panels.length !== want || S.visuals.length !== want)
        throw new Error(`${board.id}/${cond}/${a.id}: ${d.panels.length} of ${want} views and objects accepted`);
    } else if (S.deliverables.length || S.visuals.length)
      throw new Error(`${board.id}/${a.id}: text condition has visuals`);
  }
}

// ---------- CLI ----------

if (import.meta.main) {
  const out = resolve(process.argv[2] ?? "eval-results/glance/inputs");
  mkdirSync(join(out, "recordings"), { recursive: true });
  const all: Record<string, { title: string; questions: Question[] }> = {};
  for (const board of BOARDS) {
    for (const cond of CONDITIONS) {
      const events = recording(board, cond);
      check(board, cond, events);
      writeFileSync(
        join(out, "recordings", `${board.id}-${cond}.jsonl`),
        `${events.map((e) => JSON.stringify(e)).join("\n")}\n`,
      );
    }
    all[board.id] = { title: board.title, questions: questions(board) };
  }
  writeFileSync(join(out, "questions.json"), `${JSON.stringify(all, null, 1)}\n`);
  const n = Object.values(all).reduce((s, b) => s + b.questions.length, 0);
  console.log(`wrote ${BOARDS.length * CONDITIONS.length} recordings and ${n} questions to ${out}`);
}
