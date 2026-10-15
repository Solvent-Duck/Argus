// Source scoring: a small model reads each fetched source and labels where it stands on
// each claim the agent declared (with declare_claim), plus the organisation the data really comes from.
// That fills the tallies on claim cards. Runs beside the agent; never blocks it.

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { type AgentEvent, axesIn, CLAIM_TOOL, type ContentBlock, clip, type Stance, textOf } from "@argus/core";
import { z } from "zod";

const STANCES = ["support", "dispute", "mixed", "silent"] as const satisfies readonly Stance[];

// Claims are referenced by index so the schema stays fixed regardless of claim text.
const Scores = z.object({
  sources: z.array(
    z.object({
      url: z.string(),
      origin: z.string(),
      stances: z.array(z.object({ claim: z.number().int(), stance: z.enum(STANCES) })),
    }),
  ),
});

export interface StanceOptions {
  model: string;
  /** called with each scored source, as an argus `stance` event */
  emit: (ev: AgentEvent) => void;
  client?: Anthropic;
  debounceMs?: number;
  /** characters of each source sent to the model */
  excerpt?: number;
}

export class StanceScorer {
  private axes: string[] = [];
  private texts = new Map<string, string>();
  private fetchIds = new Map<string, string>();
  private scored = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy = false;
  private stopped = false;
  private client: Anthropic;
  private opts: StanceOptions;

  constructor(opts: StanceOptions) {
    this.opts = opts;
    this.client = opts.client ?? new Anthropic();
  }

  /** Feed every agent event; the scorer picks out claims and fetched sources. */
  observe(ev: AgentEvent): void {
    if (this.stopped || (ev.type !== "assistant" && ev.type !== "user")) return;
    const content = (ev as { message?: { content?: unknown } }).message?.content;
    if (!Array.isArray(content)) return;
    for (const b of content as ContentBlock[]) {
      if (ev.type === "assistant" && b.type === "text" && typeof b.text === "string") {
        for (const a of axesIn(b.text))
          if (!this.axes.includes(a)) {
            this.axes.push(a);
            this.schedule();
          }
      }
      // claims arrive as declare_claim calls; the text form is kept for older prompts. Same text as the canvas uses.
      if (ev.type === "assistant" && b.type === "tool_use" && b.name === CLAIM_TOOL) {
        const claim = clip(String((b.input as { claim?: unknown } | undefined)?.claim ?? "").trim(), 200);
        if (claim && !this.axes.includes(claim)) {
          this.axes.push(claim);
          this.schedule();
        }
      }
      if (ev.type === "assistant" && b.type === "tool_use" && (b.name === "WebFetch" || b.name === "Read")) {
        const input = (b.input ?? {}) as Record<string, unknown>;
        this.fetchIds.set(
          String(b.id),
          b.name === "Read" ? `file:${String(input.file_path ?? "")}` : String(input.url ?? ""),
        );
      }
      if (ev.type === "user" && b.type === "tool_result" && !b.is_error) {
        const url = this.fetchIds.get(String(b.tool_use_id));
        if (url) {
          this.texts.set(url, textOf(b.content).slice(0, this.opts.excerpt ?? 2000));
          this.schedule();
        }
      }
    }
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private key = (url: string, axis: string) => `${url}\u0000${axis}`;

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.score(), this.opts.debounceMs ?? 700);
  }

  private async score(): Promise<void> {
    if (this.stopped) return;
    if (this.busy) return this.schedule();
    const axes = [...this.axes];
    const todo = [...this.texts.keys()].filter((u) => axes.some((a) => !this.scored.has(this.key(u, a))));
    if (!todo.length || !axes.length) return;
    this.busy = true;
    try {
      const res = await this.client.messages.parse({
        model: this.opts.model,
        max_tokens: 4000,
        output_config: { effort: "low", format: zodOutputFormat(Scores) },
        messages: [
          {
            role: "user",
            content: prompt(
              axes,
              todo.map((u) => ({ url: u, text: this.texts.get(u) ?? "" })),
            ),
          },
        ],
      });
      if (res.stop_reason === "refusal") throw new Error("the scoring model declined");
      const out = res.parsed_output;
      if (!out) throw new Error(`no parsable output (stop_reason ${res.stop_reason})`);
      if (this.stopped) return;
      for (const item of out.sources) {
        if (!this.texts.has(item.url)) continue;
        const stances: Record<string, Stance> = {};
        for (const s of item.stances) {
          const axis = axes[s.claim - 1];
          if (axis) stances[axis] = s.stance;
        }
        for (const a of axes) this.scored.add(this.key(item.url, a));
        this.opts.emit({ type: "argus", subtype: "stance", url: item.url, origin: item.origin, stances });
      }
    } catch (err) {
      const msg = err instanceof Anthropic.APIError ? `${err.status ?? ""} ${err.message}` : (err as Error).message;
      console.error("stance scoring failed:", msg);
      for (const u of todo) for (const a of axes) this.scored.add(this.key(u, a)); // do not retry in a loop
    } finally {
      this.busy = false;
    }
  }
}

export function prompt(axes: string[], sources: { url: string; text: string }[]): string {
  return `You label sources for an analyst. For each source, say where it stands on each numbered claim: "support", "dispute", "mixed", or "silent" (the source does not address it). Also name its origin: the organization whose analysis or data it reports (for example, a news story relaying an EIA forecast has origin "EIA").

Claims:
${axes.map((a, i) => `${i + 1}. ${a}`).join("\n")}

Sources:
${sources.map((s) => `<source url="${s.url}">\n${s.text}\n</source>`).join("\n")}

Return one entry per source, with the url exactly as given and one stance per claim number.`;
}
