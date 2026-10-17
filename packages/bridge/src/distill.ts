// The distiller: when one of an agent's turns ends with a substantial answer but no deliverable (the agent never
// called begin_task), it asks a model to build one from the answer, the sources the agent read and the figures it
// cited, and emits it as `argus/deliverable` so the Board shows a shape instead of a text blob. It runs through
// the Agent SDK like the agents themselves, on the same Claude Code login, with no tools and no settings. It never
// blocks the agent, and a failure only means no distilled deliverable. Off with `--no-distill`.

import { tmpdir } from "node:os";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentEvent,
  BEGIN_TASK_TOOL,
  type ContentBlock,
  DISTILL_SYSTEM,
  type Distilled,
  type DistillInput,
  distilledOps,
  distilledSchema,
  distillPrompt,
  FIGURE_TOOL,
  textOf,
  UPDATE_TASK_TOOL,
  verdictSupported,
} from "@argus/core";
import { z } from "zod";

/** Asks the model for a `Distilled` (unvalidated). Injected in tests so they never call Claude. */
export type DistillAsk = (system: string, prompt: string) => Promise<unknown>;

export interface DistillOptions {
  model: string;
  /** called with the `argus/deliverable` event */
  emit: (ev: AgentEvent) => void;
  ask?: DistillAsk;
  /** answers shorter than this are replies, not work worth a card */
  minChars?: number;
  log?: (msg: string) => void;
}

// the CLI's validator rejects Zod's draft 2020-12 `$schema` tag, so it is left off
const { $schema: _, ...SCHEMA } = z.toJSONSchema(distilledSchema) as Record<string, unknown>;

/** One turn with no tools: the prompt in, the schema-shaped result out. */
export function sdkAsk(model: string): DistillAsk {
  return async (system, prompt) => {
    const message: SDKUserMessage = {
      type: "user",
      parent_tool_use_id: null,
      message: { role: "user", content: prompt },
    };
    async function* input() {
      yield message;
    }
    const q = query({
      prompt: input(),
      options: {
        model,
        effort: "low",
        systemPrompt: system,
        tools: [],
        settingSources: [],
        persistSession: false,
        maxTurns: 3,
        cwd: tmpdir(),
        outputFormat: { type: "json_schema", schema: SCHEMA },
      },
    });
    for await (const m of q) {
      if (m.type !== "result") continue;
      if (m.subtype !== "success") throw new Error(`distill turn failed: ${m.subtype}`);
      return m.structured_output;
    }
    throw new Error("no result from the Agent SDK");
  };
}

interface TurnTrace {
  turn: number;
  prompt: string;
  hasTask: boolean;
  /** WebFetch / Read calls by id, and the ones that succeeded */
  fetches: Map<string, string>;
  read: Map<string, string>;
  figures: DistillInput["figures"];
}

export class Distiller {
  private opts: DistillOptions;
  private ask: DistillAsk;
  private cur: TurnTrace | null = null;
  private stopped = false;
  /** distillations in flight, so tests and shutdown can wait for them */
  private pending = new Set<Promise<void>>();

  constructor(opts: DistillOptions) {
    this.opts = opts;
    this.ask = opts.ask ?? sdkAsk(opts.model);
  }

  stop(): void {
    this.stopped = true;
  }

  /** Resolves once every distillation started so far has finished. */
  async idle(): Promise<void> {
    await Promise.all([...this.pending]);
  }

  /** Feed every event of one agent. Turns answering a teammate's consult are left alone. */
  observe(ev: AgentEvent): void {
    if (this.stopped || ev.thread) return;
    if (ev.type === "argus" && ev.subtype === "turn") {
      this.cur = {
        turn: typeof ev.turn === "number" ? ev.turn : 0,
        prompt: typeof ev.text === "string" ? ev.text : "",
        hasTask: false,
        fetches: new Map(),
        read: new Map(),
        figures: [],
      };
      return;
    }
    const cur = this.cur;
    if (!cur) return;
    if (ev.type === "argus" && ev.subtype === "deliverable") cur.hasTask = true;
    const content = (ev as { message?: { content?: unknown } }).message?.content;
    if ((ev.type === "assistant" || ev.type === "user") && Array.isArray(content)) {
      for (const b of content as ContentBlock[]) {
        if (ev.type === "assistant" && b.type === "tool_use") {
          const name = String(b.name);
          const input = (b.input ?? {}) as Record<string, unknown>;
          if (name === BEGIN_TASK_TOOL || name === UPDATE_TASK_TOOL) cur.hasTask = true;
          if (name === "WebFetch" && typeof input.url === "string") cur.fetches.set(String(b.id), input.url);
          if (name === FIGURE_TOOL && typeof input.label === "string" && typeof input.value === "string")
            cur.figures.push({ label: input.label, value: input.value, ref: String(input.ref ?? "") });
        }
        if (ev.type === "user" && b.type === "tool_result" && !b.is_error) {
          const url = cur.fetches.get(String(b.tool_use_id));
          if (url) cur.read.set(url, textOf(b.content).split("\n")[0]?.slice(0, 80) || url);
        }
      }
    }
    if (ev.type === "result") {
      const answer =
        typeof (ev as { result?: unknown }).result === "string" ? String((ev as { result: string }).result) : "";
      const failed = (ev as { is_error?: unknown }).is_error === true;
      this.cur = null;
      if (cur.hasTask || failed || answer.trim().length < (this.opts.minChars ?? 200)) return;
      const job = this.distill(cur, answer).catch((err) => this.opts.log?.(`distiller: ${(err as Error).message}`));
      this.pending.add(job);
      void job.finally(() => this.pending.delete(job));
    }
  }

  private async distill(t: TurnTrace, answer: string): Promise<void> {
    const input: DistillInput = {
      prompt: t.prompt,
      answer,
      sources: [...t.read].map(([url, title]) => ({ url, title })),
      figures: t.figures,
    };
    const raw = await this.ask(DISTILL_SYSTEM, distillPrompt(input));
    if (this.stopped) return;
    const parsed = distilledSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`the model's deliverable did not match the schema: ${parsed.error.message}`);
    let d: Distilled = parsed.data;
    if (!d.worth) return;
    // a verdict the answer doesn't state is the model's opinion, not the agent's
    if (d.bottom_line?.verdict && !verdictSupported(answer, d.bottom_line.verdict))
      d = { ...d, bottom_line: { line: d.bottom_line.line } };
    const key = `distilled-${t.turn}`;
    const ops = distilledOps(d, key);
    if (!ops || (!d.bottom_line && !ops.visuals.length)) return;
    // only what survives validation is recorded
    const kept = { ...d, views: d.views.filter((_v, i) => ops.visuals.some((x) => x.id === `${key}-v${i}`)) };
    this.opts.emit({ type: "argus", subtype: "deliverable", id: key, origin: "distilled", data: kept } as AgentEvent);
  }
}
