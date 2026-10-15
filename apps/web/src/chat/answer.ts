// Splits the agent's markdown answer into paragraphs and sentences, keeping the source URLs each
// sentence cites, so hovering a sentence can light up its sources on the canvas.
// Deliberately small: the answer format is prose with **bold** and [label](url) citations.

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "cite"; label: string; url: string };
export interface Sentence {
  parts: Inline[];
  urls: string[];
}
export type Paragraph = Sentence[];

const LINK = /\[([^\]]+)\]\((https?:[^)\s]+)\)/g;
const SENTENCE_BREAK = /(?<=[.!?)])\s+(?=[A-Z“"(])/;

export function parseAnswer(text: string): Paragraph[] {
  return (
    text
      // blank lines separate paragraphs; so do single line breaks before list items ("1) …", "- …")
      .split(/\n{2,}|\n(?=\s*(?:[-*•]|\d+[.)])\s)/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((raw) => {
        const links: { label: string; url: string }[] = [];
        // "([EIA](url))" -> "[EIA](url)"
        const para = raw
          .replace(/\(\s*(\[[^\]]+\]\(https?:[^)\s]+\))\s*\)/g, "$1")
          .replace(LINK, (_, label: string, url: string) => {
            links.push({ label, url });
            return `\uE000${links.length - 1}\uE000`;
          });
        return para.split(SENTENCE_BREAK).map((sent) => {
          const parts: Inline[] = [];
          const urls: string[] = [];
          for (const piece of sent.split(/(\uE000\d+\uE000|\*\*[^*]+\*\*)/)) {
            if (!piece) continue;
            const cite = /^\uE000(\d+)\uE000$/.exec(piece);
            const link = cite ? links[Number(cite[1])] : undefined;
            if (link) {
              urls.push(link.url);
              parts.push({ kind: "cite", ...link });
            } else if (/^\*\*[^*]+\*\*$/.test(piece)) parts.push({ kind: "strong", text: piece.slice(2, -2) });
            else parts.push({ kind: "text", text: piece });
          }
          return { parts, urls };
        });
      })
  );
}
