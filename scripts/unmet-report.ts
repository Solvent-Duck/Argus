// The unmet-intent report: what agents wanted to show that the view grammar can't draw yet. Every present_view call
// may say so in `unmet` ("wanted a Sankey of fund flows"); this reads recordings, groups those notes by the shape
// they ask for, and counts them, with what was drawn instead. The counts are the backlog for new marks.
// Run with `node scripts/unmet-report.ts [dirs or files…]` (default: runs/ and fixtures/). Prints Markdown.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { chooseView, parseJsonl, VIEW_TOOL } from "@argus/core";

const ROOT = resolve(import.meta.dirname, "..");

/** Shapes agents ask for by name, most specific first; anything else groups as "other". */
const SHAPES: [string, RegExp][] = [
  ["sankey / flow diagram", /sankey|flow diagram|alluvial/],
  ["map", /\bmaps?\b|choropleth|geograph|by (state|region|county) on a map/],
  ["gantt / ranges", /gantt|date ranges?|schedule bars?/],
  ["treemap / sunburst", /treemap|sunburst|nested (parts|shares)/],
  ["network / graph", /network|graph of|org chart|relationships between/],
  ["box plot / histogram", /box ?plot|histogram|distribution of each/],
  ["slope / dumbbell", /slope|dumbbell|before and after/],
  ["bubble", /bubble/],
  ["radar", /radar|spider/],
  ["bullet / target", /bullet|against (a )?target|vs\.? target/],
  ["candlestick", /candlestick|ohlc/],
  ["venn / overlap", /venn|overlap/],
];

export interface Unmet {
  file: string;
  id: string;
  title: string;
  intent: string;
  unmet: string;
  drawn: string;
  shape: string;
}

export function shapeOf(text: string): string {
  const t = text.toLowerCase();
  return SHAPES.find(([, re]) => re.test(t))?.[0] ?? "other";
}

/** Every present_view call with an `unmet` note in a recording's events. */
export function collect(file: string, events: unknown[]): Unmet[] {
  const out: Unmet[] = [];
  for (const ev of events) {
    const content = (ev as { type?: string; message?: { content?: unknown } }).message?.content;
    if ((ev as { type?: string }).type !== "assistant" || !Array.isArray(content)) continue;
    for (const b of content as { type?: string; name?: string; input?: Record<string, unknown> }[]) {
      if (b.type !== "tool_use" || b.name !== VIEW_TOOL || typeof b.input?.unmet !== "string") continue;
      const r = chooseView(b.input);
      out.push({
        file,
        id: String(b.input.id ?? ""),
        title: String(b.input.title ?? ""),
        intent: String(b.input.intent ?? ""),
        unmet: b.input.unmet.trim(),
        drawn: r.ok ? r.mark : "rejected",
        shape: shapeOf(b.input.unmet),
      });
    }
  }
  return out;
}

export function report(items: Unmet[], scanned: number): string {
  const groups = new Map<string, Unmet[]>();
  for (const it of items) groups.set(it.shape, [...(groups.get(it.shape) ?? []), it]);
  const ranked = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const lines = [
    "# Unmet view intents",
    "",
    `${items.length} present_view call${items.length === 1 ? "" : "s"} said what they wanted and couldn't get, in ${scanned} recording${scanned === 1 ? "" : "s"}.`,
    "",
  ];
  if (!items.length) return lines.join("\n");
  lines.push("| Wanted | Times | Drawn instead |", "|---|---|---|");
  for (const [shape, xs] of ranked) {
    const drawn = [...new Set(xs.map((x) => x.drawn))].join(", ");
    lines.push(`| ${shape} | ${xs.length} | ${drawn} |`);
  }
  lines.push("");
  for (const [shape, xs] of ranked) {
    lines.push(`## ${shape}`, "");
    for (const x of xs.slice(0, 5))
      lines.push(`- “${x.unmet}” (${x.intent}, drawn as ${x.drawn}: “${x.title}”, ${x.file})`);
    if (xs.length > 5) lines.push(`- …and ${xs.length - 5} more`);
    lines.push("");
  }
  return lines.join("\n");
}

function* jsonlFiles(path: string): Generator<string> {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isFile()) {
    if (path.endsWith(".jsonl")) yield path;
    return;
  }
  for (const name of readdirSync(path)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    yield* jsonlFiles(join(path, name));
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const roots = (args.length ? args : ["runs", "fixtures"]).map((a) => resolve(a));
  const items: Unmet[] = [];
  let scanned = 0;
  for (const root of roots)
    for (const file of jsonlFiles(root)) {
      scanned++;
      items.push(...collect(relative(ROOT, file), parseJsonl(readFileSync(file, "utf8"))));
    }
  console.log(report(items, scanned));
}
