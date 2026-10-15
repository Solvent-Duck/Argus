// A small Markdown renderer for agent-written text (plans): headings, lists, code fences, paragraphs,
// **bold** and `code`. It builds React elements, so nothing is ever injected as HTML.

import type { ReactNode } from "react";

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    out.push(
      t.startsWith("**") ? (
        <strong key={m.index}>{t.slice(2, -2)}</strong>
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
  | { type: "ul" | "ol"; items: string[] }
  | { type: "code"; text: string }
  | { type: "p"; text: string }
);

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
      else blocks.push({ id: blocks.length, type: kind, items: [li[2] ?? ""] });
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line.trim());
  }
  flush();
  return blocks;
}

function List({ items, ordered }: { items: string[]; ordered: boolean }) {
  const lis = items.map((t, j) => ({ t, key: `${j}:${t.slice(0, 24)}` }));
  const children = lis.map(({ t, key }) => <li key={key}>{inline(t)}</li>);
  return ordered ? <ol>{children}</ol> : <ul>{children}</ul>;
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`md ${className ?? ""}`}>
      {parseBlocks(text).map((b) => {
        switch (b.type) {
          case "h":
            return (
              <p key={b.id} className={`md-h md-h${b.level}`}>
                {inline(b.text)}
              </p>
            );
          case "ul":
          case "ol":
            return <List key={b.id} items={b.items} ordered={b.type === "ol"} />;
          case "code":
            return <pre key={b.id}>{b.text}</pre>;
          default:
            return <p key={b.id}>{inline(b.text)}</p>;
        }
      })}
    </div>
  );
}
