// Parses the agent's markdown answer into blocks (headings, lists, tables, code, paragraphs). Inside each
// block, text is split into sentences that keep the source URLs they cite, so hovering a sentence can light
// up its sources on the canvas. Deliberately small: no HTML, and links are only kept for http(s).

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "em"; text: string }
  | { kind: "code"; text: string }
  | { kind: "cite"; label: string; url: string };
export interface Sentence {
  parts: Inline[];
  urls: string[];
}
export type Cell = Sentence[];

export type Block =
  | { kind: "p"; sentences: Sentence[] }
  | { kind: "h"; level: number; sentences: Sentence[] }
  | { kind: "ul" | "ol"; items: Cell[] }
  | { kind: "table"; head: Cell[]; rows: Cell[][] }
  | { kind: "code"; text: string };

const LINK = /\[([^\]]+)\]\((https?:[^)\s]+)\)/g;
const SENTENCE_BREAK = /(?<=[.!?)])\s+(?=[A-Z“"(])/;
const INLINE = /(\d+|\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/;
const FENCE = /^\s*(```|~~~)/;
const HEADING = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^\s*(?:[-*+•]|(\d+)[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function toSentences(raw: string): Sentence[] {
  const links: { label: string; url: string }[] = [];
  // "([EIA](url))" -> "[EIA](url)"
  const text = raw
    .replace(/\(\s*(\[[^\]]+\]\(https?:[^)\s]+\))\s*\)/g, "$1")
    .replace(LINK, (_, label: string, url: string) => {
      links.push({ label, url });
      return `${links.length - 1}`;
    });
  return text
    .split(SENTENCE_BREAK)
    .map((sent) => {
      const parts: Inline[] = [];
      const urls: string[] = [];
      for (const piece of sent.split(INLINE)) {
        if (!piece) continue;
        const cite = /^(\d+)$/.exec(piece);
        const link = cite ? links[Number(cite[1])] : undefined;
        if (link) {
          urls.push(link.url);
          parts.push({ kind: "cite", ...link });
        } else if (piece.startsWith("**") && piece.endsWith("**") && piece.length > 4) {
          parts.push({ kind: "strong", text: piece.slice(2, -2) });
        } else if (piece.startsWith("`") && piece.endsWith("`") && piece.length > 2) {
          parts.push({ kind: "code", text: piece.slice(1, -1) });
        } else if (piece.startsWith("*") && piece.endsWith("*") && piece.length > 2) {
          parts.push({ kind: "em", text: piece.slice(1, -1) });
        } else parts.push({ kind: "text", text: piece });
      }
      return { parts, urls };
    })
    .filter((s) => s.parts.length > 0);
}

/** "| a | b |" -> ["a", "b"]; the outer pipes are optional. */
function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

export function parseAnswer(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  // Open paragraph and list, flushed whenever a different kind of block starts.
  const open: { para: string[]; list: { kind: "ul" | "ol"; items: string[] } | null } = { para: [], list: null };
  const flushPara = () => {
    if (open.para.length) blocks.push({ kind: "p", sentences: toSentences(open.para.join(" ")) });
    open.para = [];
  };
  const flushList = () => {
    if (open.list) blocks.push({ kind: open.list.kind, items: open.list.items.map(toSentences) });
    open.list = null;
  };
  const flushAll = () => {
    flushPara();
    flushList();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").replace(/^\s*>\s?/, "");
    if (FENCE.test(line)) {
      flushAll();
      const code: string[] = [];
      for (i++; i < lines.length && !FENCE.test(lines[i] ?? ""); i++) code.push(lines[i] ?? "");
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    if (line.includes("|") && TABLE_SEP.test(lines[i + 1] ?? "")) {
      flushAll();
      const head = cells(line).map(toSentences);
      const rows: Cell[][] = [];
      for (i += 2; i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim(); i++) {
        rows.push(cells(lines[i] ?? "").map(toSentences));
      }
      i--; // the outer loop steps past the line that ended the table
      blocks.push({ kind: "table", head, rows });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flushAll();
      blocks.push({ kind: "h", level: heading[1]?.length ?? 1, sentences: toSentences(heading[2] ?? "") });
      continue;
    }
    if (RULE.test(line)) {
      flushAll();
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      flushPara();
      const kind = bullet[1] ? "ol" : "ul";
      if (open.list && open.list.kind !== kind) flushList();
      open.list ??= { kind, items: [] };
      open.list.items.push(bullet[2] ?? "");
      continue;
    }
    if (!line.trim()) {
      flushAll();
      continue;
    }
    if (open.list) {
      // indented or unmarked text right after an item continues that item
      const last = open.list.items.length - 1;
      open.list.items[last] = `${open.list.items[last] ?? ""} ${line.trim()}`;
      continue;
    }
    open.para.push(line.trim());
  }
  flushAll();
  return blocks;
}
