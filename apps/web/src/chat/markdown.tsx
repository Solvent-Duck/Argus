// A small Markdown renderer for agent-written text (plans, answers on the Board): headings, lists, tables, code
// fences, paragraphs, **bold**, `code` and links (shown as their label). It builds React elements, so nothing is
// ever injected as HTML.

import type { ReactNode } from "react";

/** An address on the canvas (core's `place.ts`). */
const PLACE = /^(all$|repo\/|agent\/)/;
type OnPlace = ((at: string) => void) | undefined;

function inline(text: string, onPlace: OnPlace): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    out.push(
      t.startsWith("**") ? (
        <strong key={m.index}>{t.slice(2, -2)}</strong>
      ) : t.startsWith("[") && onPlace && PLACE.test(t.slice(t.indexOf("](") + 2)) ? (
        <button
          key={m.index}
          type="button"
          className="linkbtn"
          onClick={() => onPlace(t.slice(t.indexOf("](") + 2, -1))}
        >
          {t.slice(1, t.indexOf("]("))}
        </button>
      ) : t.startsWith("[") ? (
        <span key={m.index}>{t.slice(1, t.indexOf("]("))}</span>
      ) : (
        <code key={m.index}>{t.slice(1, -1)}</code>
      ),
    );
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block = { id: number } & (
  | { type: "h"; level: number; text: string }
  | { type: "ul" | "ol"; items: string[]; start: number }
  | { type: "code"; text: string }
  | { type: "table"; head: string[]; rows: string[][] }
  | { type: "p"; text: string }
);

const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
/** "| a | b |" -> ["a", "b"] */
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

export function parseBlocks(src: string): Block[] {
  const blocks: Block[] = [];
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ id: blocks.length, type: "p", text: para.join(" ") });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/^```/.test(line)) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i] ?? ""); i++) code.push(lines[i] ?? "");
      blocks.push({ id: blocks.length, type: "code", text: code.join("\n") });
      continue;
    }
    // a table: a row of cells, a separator row of dashes, then rows until a line without a pipe
    if (line.includes("|") && TABLE_SEP.test(lines[i + 1] ?? "")) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && (lines[i] ?? "").includes("|"); i++) rows.push(cells(lines[i] ?? ""));
      i--;
      blocks.push({ id: blocks.length, type: "table", head, rows });
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ id: blocks.length, type: "h", level: (h[1] ?? "#").length, text: h[2] ?? "" });
      continue;
    }
    const li = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const kind = li[1] ? "ol" : "ul";
      const prev = blocks.at(-1);
      if (prev && prev.type === kind) prev.items.push(li[2] ?? "");
      else blocks.push({ id: blocks.length, type: kind, items: [li[2] ?? ""], start: Number(li[1] ?? 1) });
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line.trim());
  }
  flush();
  return blocks;
}

function List({
  items,
  ordered,
  start,
  onPlace,
}: {
  items: string[];
  ordered: boolean;
  start: number;
  onPlace: OnPlace;
}) {
  const lis = items.map((t, j) => ({ t, key: `${j}:${t.slice(0, 24)}` }));
  const children = lis.map(({ t, key }) => <li key={key}>{inline(t, onPlace)}</li>);
  return ordered ? <ol start={start}>{children}</ol> : <ul>{children}</ul>;
}

/** A table in its own scroll box, so a wide one scrolls rather than widening the card. */
function Table({ head, rows, onPlace }: { head: string[]; rows: string[][]; onPlace: OnPlace }) {
  return (
    <div className="md-table">
      <table>
        <thead>
          <tr>
            {head.map((h, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional
              <th key={i}>{inline(h, onPlace)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
            <tr key={ri}>
              {head.map((_, ci) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional
                <td key={ci}>{inline(r[ci] ?? "", onPlace)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Markdown({
  text,
  className,
  onPlace,
}: {
  text: string;
  className?: string;
  /** makes links to places on the canvas go there */
  onPlace?: (at: string) => void;
}) {
  return (
    <div className={`md ${className ?? ""}`}>
      {parseBlocks(text).map((b) => {
        switch (b.type) {
          case "h":
            return (
              <p key={b.id} className={`md-h md-h${b.level}`}>
                {inline(b.text, onPlace)}
              </p>
            );
          case "ul":
          case "ol":
            return <List key={b.id} items={b.items} ordered={b.type === "ol"} start={b.start} onPlace={onPlace} />;
          case "code":
            return <pre key={b.id}>{b.text}</pre>;
          case "table":
            return <Table key={b.id} head={b.head} rows={b.rows} onPlace={onPlace} />;
          default:
            return <p key={b.id}>{inline(b.text, onPlace)}</p>;
        }
      })}
    </div>
  );
}
