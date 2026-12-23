// The agent's written answer: real headings, lists, tables and code blocks, with each sentence hoverable
// so it lights up the sources it cites on the canvas.

import { useMemo } from "react";
import { sourceClick } from "../engine/goto.ts";
import { setHighlight } from "../engine/store.ts";
import { type Cell, parseAnswer, type Sentence } from "./answer.ts";

function Sentences({ sentences, highlight }: { sentences: Cell; highlight: ReadonlySet<string> | null }) {
  return sentences.map((s: Sentence, j) => (
    <span
      // biome-ignore lint/suspicious/noArrayIndexKey: sentences are positional and never reorder
      key={j}
      className={`sent${s.urls.length ? " linked" : ""}${highlight && s.urls.some((u) => highlight.has(u)) ? " hl" : ""}`}
      onMouseEnter={() => setHighlight(s.urls.length ? s.urls : null)}
    >
      {s.parts.map((part, k) =>
        part.kind === "cite" ? (
          <a
            // biome-ignore lint/suspicious/noArrayIndexKey: inline parts are positional
            key={k}
            className="cite"
            href={part.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => sourceClick(e, part.url)}
          >
            {part.label}
          </a>
        ) : part.kind === "strong" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: inline parts are positional
          <strong key={k}>{part.text}</strong>
        ) : part.kind === "em" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: inline parts are positional
          <em key={k}>{part.text}</em>
        ) : part.kind === "code" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: inline parts are positional
          <code key={k}>{part.text}</code>
        ) : (
          part.text
        ),
      )}{" "}
    </span>
  ));
}

export function Answer({ text, highlight }: { text: string; highlight: ReadonlySet<string> | null }) {
  const blocks = useMemo(() => parseAnswer(text), [text]);
  return (
    <div className="msg-answer">
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "h": {
            const Tag = b.level <= 2 ? "h3" : "h4";
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional and never reorder
              <Tag key={i} className="ans-h">
                <Sentences sentences={b.sentences} highlight={highlight} />
              </Tag>
            );
          }
          case "ul":
          case "ol": {
            const items = b.items.map((item, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: list items are positional
              <li key={j}>
                <Sentences sentences={item} highlight={highlight} />
              </li>
            ));
            return b.kind === "ol" ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional and never reorder
              <ol key={i}>{items}</ol>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional and never reorder
              <ul key={i}>{items}</ul>
            );
          }
          case "table":
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional and never reorder
              <div key={i} className="ans-table">
                <table>
                  <thead>
                    <tr>
                      {b.head.map((c, j) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
                        <th key={j}>
                          <Sentences sentences={c} highlight={highlight} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
                      <tr key={j}>
                        {row.map((c, k) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
                          <td key={k}>
                            <Sentences sentences={c} highlight={highlight} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "code":
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional and never reorder
              <pre key={i}>
                <code>{b.text}</code>
              </pre>
            );
          default:
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional and never reorder
              <p key={i}>
                <Sentences sentences={b.sentences} highlight={highlight} />
              </p>
            );
        }
      })}
    </div>
  );
}
