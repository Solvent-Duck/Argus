// Toolkits: declarative entries that tell the tool registry how to draw tools it has no built-in descriptor for
// (MCP servers, connectors, skills, plugin tools). Claude writes them during `/setup` through the argus server's
// `save_toolkit` tool; the bridge stores them and streams them as `argus/toolkit`, so a recording replays with the
// toolkit it was made with. Entries are data only: a glob, a kind, an icon from a fixed set, and templates over
// the call's input and result. Nothing in an entry is ever evaluated as code.

import { z } from "zod";

/** Icons a toolkit entry may name. The web app has one glyph for each. */
export const TOOLKIT_ICONS = [
  "integration",
  "ticket",
  "mail",
  "chat",
  "calendar",
  "doc",
  "database",
  "code",
  "chart",
  "search",
  "link",
  "cloud",
  "user",
  "bell",
] as const;
export type ToolkitIcon = (typeof TOOLKIT_ICONS)[number];

/** Card kinds a toolkit may choose. Question, plan and the like belong to built-ins only. */
export const TOOLKIT_KINDS = ["integration", "compute", "effect", "resource", "meta"] as const;

/**
 * `gather` draws the call as a source that was read (it can be cited); `act` draws it as a call card.
 * The other lanes hold the user's inputs, claims and results, which tool calls never are.
 */
export const TOOLKIT_LANES = ["gather", "act"] as const;

const MAX_TEMPLATE = 160;
const pathSchema = z
  .string()
  .max(80)
  .regex(/^(input|result)(\.[A-Za-z0-9_-]+|\[\d+\])*$/, "a path like input.title or result.items[0].url");
const templateSchema = z
  .string()
  .max(MAX_TEMPLATE)
  .refine((s) => [...s.matchAll(/\{([^}]*)\}/g)].every((m) => pathSchema.safeParse(m[1]).success), {
    message: "placeholders must be {input.<field>} or {result.<field>}",
  });

export const toolkitEntrySchema = z
  .object({
    /** an exact tool name, `mcp__<server>__*` glob, or `skill:<name>` for a Skill call */
    match: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[A-Za-z0-9_:.*-]+$/, "letters, digits, _ - . : and * only"),
    kind: z.enum(TOOLKIT_KINDS),
    lane: z.enum(TOOLKIT_LANES).optional(),
    icon: z.enum(TOOLKIT_ICONS).optional(),
    /** template for the card title, e.g. "Linear · {input.title}" */
    label: templateSchema.optional(),
    /** template for the one-line result, e.g. "{result.identifier} {result.state}" */
    summary: templateSchema.optional(),
    /** paths that hold URLs or file paths, so cited sources and highlights can find the call */
    links: z
      .object({ urls: z.array(pathSchema).max(4).default([]), files: z.array(pathSchema).max(4).default([]) })
      .optional(),
    readOnly: z.boolean().optional(),
  })
  .strict();

export type ToolkitEntry = z.infer<typeof toolkitEntrySchema>;
export const toolkitSchema = z.array(toolkitEntrySchema).max(200);

/** Validates entries, with errors written for the agent to fix its call. */
export function parseToolkit(raw: unknown): { ok: true; entries: ToolkitEntry[] } | { ok: false; error: string } {
  const r = toolkitSchema.safeParse(raw);
  if (r.success) return { ok: true, entries: r.data };
  const lines = r.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "entries"}: ${i.message}`);
  if (r.error.issues.length > lines.length) lines.push(`…and ${r.error.issues.length - lines.length} more`);
  return { ok: false, error: lines.join("\n") };
}

/** The name an entry matches against: the tool name, or `skill:<name>` for a Skill call. */
export function matchName(tool: string, input: Record<string, unknown>): string {
  if (tool === "Skill") {
    const s = typeof input.skill === "string" ? input.skill : typeof input.command === "string" ? input.command : "";
    return s ? `skill:${s}` : tool;
  }
  return tool;
}

const globRe = (pattern: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);

export function matchesPattern(pattern: string, name: string): boolean {
  return pattern.includes("*") ? globRe(pattern).test(name) : pattern === name;
}

/** The entry for a tool: an exact match wins, then the longest glob. */
export function findEntry(entries: readonly ToolkitEntry[], name: string): ToolkitEntry | undefined {
  let best: ToolkitEntry | undefined;
  for (const e of entries) {
    if (!matchesPattern(e.match, name)) continue;
    if (e.match === name) return e;
    if (!best || e.match.length > best.match.length) best = e;
  }
  return best;
}

/**
 * Merges toolkits in order, later ones winning per `match` (user, then project).
 * Entries keep the position of their first appearance.
 */
export function mergeToolkits(...lists: readonly (readonly ToolkitEntry[])[]): ToolkitEntry[] {
  const out = new Map<string, ToolkitEntry>();
  for (const list of lists) for (const e of list) out.set(e.match, e);
  return [...out.values()];
}

/** Reads `input.a.b[0]` style paths from `{input, result}`. */
export function getPath(root: { input?: unknown; result?: unknown }, path: string): unknown {
  let cur: unknown = root;
  for (const m of path.matchAll(/[A-Za-z0-9_-]+|\[(\d+)\]/g)) {
    if (cur === null || typeof cur !== "object") return undefined;
    const key = m[1] !== undefined ? Number(m[1]) : m[0];
    cur = (cur as Record<string | number, unknown>)[key];
  }
  return cur;
}

const asText = (v: unknown): string =>
  v === undefined || v === null
    ? ""
    : typeof v === "string"
      ? v
      : typeof v === "number" || typeof v === "boolean"
        ? String(v)
        : Array.isArray(v)
          ? `${v.length} items`
          : "";

/** Fills a template's placeholders. Missing values render empty and the result is trimmed. */
export function renderTemplate(tpl: string, root: { input?: unknown; result?: unknown }): string {
  return tpl
    .replace(/\{([^}]*)\}/g, (_, p: string) => asText(getPath(root, p.trim())))
    .replace(/\s+/g, " ")
    .replace(/^[\s·:|-]+|[\s·:|-]+$/g, "")
    .trim();
}

/** URLs and files a call points at, by the entry's link paths. */
export function entryLinks(e: ToolkitEntry, root: { input?: unknown; result?: unknown }): string[] {
  const out: string[] = [];
  for (const p of e.links?.urls ?? []) {
    const v = getPath(root, p);
    for (const x of Array.isArray(v) ? v : [v]) if (typeof x === "string" && /^https?:\/\//.test(x)) out.push(x);
  }
  for (const p of e.links?.files ?? []) {
    const v = getPath(root, p);
    for (const x of Array.isArray(v) ? v : [v]) if (typeof x === "string" && x) out.push(`file:${x}`);
  }
  return [...new Set(out)];
}

/** Tool names a toolkit has nothing for: MCP tools, plus skills by `skill:<name>`. Built-ins are covered already. */
export function uncoveredTools(
  caps: { tools: readonly string[]; skills: readonly string[] },
  entries: readonly ToolkitEntry[],
): string[] {
  const names = [
    ...caps.tools.filter((t) => t.startsWith("mcp__") && !t.startsWith("mcp__argus__")),
    ...caps.skills.filter((s) => !s.startsWith("argus:")).map((s) => `skill:${s}`),
  ];
  return names.filter((n) => !findEntry(entries, n));
}
