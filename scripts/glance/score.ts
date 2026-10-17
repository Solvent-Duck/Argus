// Scores the glance eval: shows a model each Board screenshot (full size and half size, with and without
// deliverables) and asks the Board's multiple-choice questions in one turn. The model may answer "Not shown" (or
// "None"), so it gets credit only for what the Board actually shows. Writes results.json and report.md.
// It runs through the Claude Agent SDK, like the bridge, so it uses your Claude Code login: no API key needed.
// About 20 turns with no tools; never run in CI or tests.
// Run with `node scripts/glance/score.ts [inputs dir] [shots dir] [--model claude-opus-5-5]` after shoot.ts.
// `--dry-run` skips the model and answers "Not shown" to everything, to check the pipeline and the report.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { CONDITION_LABEL, CONDITIONS, type Condition, type Question } from "./build.ts";

const RESOLUTIONS = ["full", "glance"] as const;
type Resolution = (typeof RESOLUTIONS)[number];

const SYSTEM = [
  "You are glancing at a dashboard that shows several AI agents at work, one card per agent.",
  "Answer each multiple-choice question using only what the screenshot shows.",
  'If the screenshot does not show the answer, choose "Not shown" (or "None" where the question allows it). Do not guess from what is likely.',
  "Choose exactly one of the listed options for every question, copied exactly.",
].join(" ");

const Answers = z.object({
  answers: z.array(z.object({ id: z.string(), choice: z.string() })),
});

// the CLI's validator rejects Zod's draft 2020-12 `$schema` tag, so it is left off
const { $schema: _, ...ANSWERS_SCHEMA } = z.toJSONSchema(Answers) as Record<string, unknown>;

interface Graded {
  board: string;
  condition: Condition;
  resolution: Resolution;
  id: string;
  kind: Question["kind"];
  answer: string;
  choice: string;
  correct: boolean;
}

/** One turn: the screenshot and the questions in, schema-checked answers out. No tools, no settings, no session file. */
async function ask(
  model: string,
  image: Buffer,
  qs: Question[],
): Promise<{ answers: Map<string, string>; costUsd: number }> {
  const list = qs.map((q) => ({ id: q.id, question: q.text, options: q.options }));
  const message: SDKUserMessage = {
    type: "user",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: image.toString("base64") } },
        { type: "text", text: `Questions:\n${JSON.stringify(list, null, 1)}` },
      ],
    },
  };
  async function* prompt() {
    yield message;
  }
  const q = query({
    prompt: prompt(),
    options: {
      model,
      effort: "low",
      systemPrompt: SYSTEM,
      tools: [],
      settingSources: [],
      persistSession: false,
      maxTurns: 3,
      cwd: tmpdir(),
      outputFormat: { type: "json_schema", schema: ANSWERS_SCHEMA },
    },
  });
  for await (const m of q) {
    if (m.type !== "result") continue;
    if (m.subtype !== "success") throw new Error(`the turn failed: ${m.subtype}`);
    const parsed = Answers.safeParse(m.structured_output);
    if (!parsed.success) throw new Error(`answers did not match the schema: ${parsed.error.message}`);
    return {
      answers: new Map(parsed.data.answers.map((a) => [a.id, a.choice.trim()])),
      costUsd: m.total_cost_usd,
    };
  }
  throw new Error("no result from the Agent SDK");
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "–");

function report(graded: Graded[], model: string, costUsd: number, dry: boolean): string {
  const cell = (pred: (g: Graded) => boolean) => {
    const xs = graded.filter(pred);
    return `${pct(xs.filter((g) => g.correct).length, xs.length)} (${xs.filter((g) => g.correct).length}/${xs.length})`;
  };
  const kinds = [...new Set(graded.map((g) => g.kind))];
  const lines = [
    "# Glance eval",
    "",
    `${dry ? "Dry run, no model called" : `Model: \`${model}\``}. ${new Set(graded.map((g) => g.board)).size} Boards, ${graded.length / (CONDITIONS.length * RESOLUTIONS.length)} questions, each asked of all ${CONDITIONS.length * RESOLUTIONS.length} versions of its Board. Cost: $${costUsd.toFixed(2)}.`,
    "",
    "Each Board is photographed as it fits a 1440×1000 window (what is below the fold is not seen), at full size and at half size (small text blurs).",
    "",
    "## Accuracy",
    "",
    "| | Full size | Half size |",
    "|---|---|---|",
    ...CONDITIONS.map(
      (c) =>
        `| ${CONDITION_LABEL[c]} | ${cell((g) => g.condition === c && g.resolution === "full")} | ${cell((g) => g.condition === c && g.resolution === "glance")} |`,
    ),
    "",
    "## By question",
    "",
    `| Question | ${CONDITIONS.flatMap((c) => RESOLUTIONS.map((r) => `${CONDITION_LABEL[c]}, ${r === "full" ? "full" : "half"}`)).join(" | ")} |`,
    `|---|${CONDITIONS.flatMap(() => RESOLUTIONS.map(() => "---")).join("|")}|`,
    ...kinds.map(
      (k) =>
        `| ${k} | ${CONDITIONS.flatMap((c) => RESOLUTIONS.map((r) => cell((g) => g.kind === k && g.condition === c && g.resolution === r))).join(" | ")} |`,
    ),
    "",
    "## Answered “Not shown”",
    "",
    "| | Full size | Half size |",
    "|---|---|---|",
    ...CONDITIONS.map(
      (c) =>
        `| ${CONDITION_LABEL[c]} | ${RESOLUTIONS.map((r) => {
          const xs = graded.filter((g) => g.condition === c && g.resolution === r);
          return pct(xs.filter((g) => g.choice === "Not shown").length, xs.length);
        }).join(" | ")} |`,
    ),
    "",
    "## Misses",
    "",
    "| Board | Condition | Size | Question | Answer | Chose |",
    "|---|---|---|---|---|---|",
    ...graded
      .filter((g) => !g.correct)
      .map((g) => `| ${g.board} | ${g.condition} | ${g.resolution} | ${g.id} | ${g.answer} | ${g.choice} |`),
    "",
  ];
  return lines.join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = args.indexOf("--model");
  const model = flag >= 0 ? (args[flag + 1] ?? "claude-opus-5-5") : "claude-opus-5-5";
  const [inputsArg, shotsArg] = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--model");
  const inputs = resolve(inputsArg ?? "eval-results/glance/inputs");
  const shots = resolve(shotsArg ?? "eval-results/glance/shots");
  const boards: Record<string, { title: string; questions: Question[] }> = JSON.parse(
    readFileSync(join(inputs, "questions.json"), "utf8"),
  );
  const dry = args.includes("--dry-run");
  const graded: Graded[] = [];
  let costUsd = 0;
  for (const [board, { questions }] of Object.entries(boards))
    for (const condition of CONDITIONS)
      for (const resolution of RESOLUTIONS) {
        const image = readFileSync(join(shots, `${board}-${condition}-${resolution}.png`));
        const r = dry
          ? { answers: new Map(questions.map((q) => [q.id, "Not shown"])), costUsd: 0 }
          : await ask(model, image, questions);
        costUsd += r.costUsd;
        for (const q of questions) {
          const choice = r.answers.get(q.id) ?? "(no answer)";
          graded.push({
            board,
            condition,
            resolution,
            id: q.id,
            kind: q.kind,
            answer: q.answer,
            choice,
            correct: choice === q.answer,
          });
        }
        const right = graded.filter(
          (g) => g.board === board && g.condition === condition && g.resolution === resolution,
        );
        console.log(`${board} ${condition} ${resolution}: ${right.filter((g) => g.correct).length}/${right.length}`);
      }
  const out = resolve(join(shots, "..", "results", new Date().toISOString().replace(/[:.]/g, "-")));
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "results.json"), `${JSON.stringify({ model, costUsd, graded }, null, 1)}\n`);
  writeFileSync(join(out, "report.md"), report(graded, model, costUsd, dry));
  console.log(`\nreport: ${join(out, "report.md")}`);
}
