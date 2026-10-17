// Paths and templates over a tool call: `input.a.b[0]` reads a value, `"Linear · {input.title}"` fills a line.
// Shared by toolkit entries and their `produces` mappings. Pure data access; nothing is evaluated.

/** Reads `input.a.b[0]` style paths from `{input, result}`. */
export function getPath(root: { input?: unknown; result?: unknown; item?: unknown }, path: string): unknown {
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
export function renderTemplate(tpl: string, root: { input?: unknown; result?: unknown; item?: unknown }): string {
  return tpl
    .replace(/\{([^}]*)\}/g, (_, p: string) => asText(getPath(root, p.trim())))
    .replace(/\s+/g, " ")
    .replace(/^[\s·:|-]+|[\s·:|-]+$/g, "")
    .trim();
}
