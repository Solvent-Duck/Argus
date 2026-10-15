import { describe, expect, it } from "vitest";
import { parseAnswer } from "./answer.ts";

describe("parseAnswer inline", () => {
  it("splits sentences and keeps their citations", () => {
    const [p] = parseAnswer("Brent is **high** ([EIA](https://eia.gov/a)). Stocks lag. See [IEA](https://iea.org/b).");
    expect(p?.kind).toBe("p");
    const s = p?.kind === "p" ? p.sentences : [];
    expect(s).toHaveLength(3);
    expect(s[0]?.urls).toEqual(["https://eia.gov/a"]);
    expect(s[0]?.parts).toContainEqual({ kind: "strong", text: "high" });
    expect(s[1]?.urls).toEqual([]);
    expect(s[2]?.parts.at(-2)).toEqual({ kind: "cite", label: "IEA", url: "https://iea.org/b" });
  });

  it("does not turn non-http links into citations", () => {
    const [p] = parseAnswer("A [x](javascript:alert(1)) link.");
    expect(p?.kind === "p" && p.sentences[0]?.urls).toEqual([]);
  });

  it("parses emphasis and inline code", () => {
    const [p] = parseAnswer("Use *care* with `npm run dev`.");
    expect(p?.kind === "p" && p.sentences[0]?.parts).toEqual([
      { kind: "text", text: "Use " },
      { kind: "em", text: "care" },
      { kind: "text", text: " with " },
      { kind: "code", text: "npm run dev" },
      { kind: "text", text: "." },
    ]);
  });
});

describe("parseAnswer blocks", () => {
  it("splits paragraphs on blank lines", () => {
    expect(parseAnswer("One.\n\nTwo.\n\n\n").map((b) => b.kind)).toEqual(["p", "p"]);
  });

  it("turns bullet and numbered lines into list items without their markers", () => {
    const blocks = parseAnswer("Intro line\n- first\n- second\n\n1) BLUE HERON\n2) Red");
    expect(blocks.map((b) => b.kind)).toEqual(["p", "ul", "ol"]);
    const ul = blocks[1];
    expect(ul?.kind === "ul" && ul.items.map((i) => i[0]?.parts[0])).toEqual([
      { kind: "text", text: "first" },
      { kind: "text", text: "second" },
    ]);
  });

  it("keeps a wrapped line inside its list item", () => {
    const [ul] = parseAnswer("- A long item\n  that wraps\n- Next");
    expect(ul?.kind === "ul" && ul.items).toHaveLength(2);
  });

  it("parses headings and strips the hashes", () => {
    const [h] = parseAnswer("## Sources");
    expect(h).toMatchObject({ kind: "h", level: 2 });
    expect(h?.kind === "h" && h.sentences[0]?.parts).toEqual([{ kind: "text", text: "Sources" }]);
  });

  it("parses a pipe table with a separator row", () => {
    const [t] = parseAnswer("| Name | Value |\n|---|---|\n| Brent | 84 |\n| WTI | 80 |");
    expect(t?.kind).toBe("table");
    expect(t?.kind === "table" && t.head).toHaveLength(2);
    expect(t?.kind === "table" && t.rows).toHaveLength(2);
  });

  it("keeps fenced code verbatim", () => {
    const [c] = parseAnswer("```\n# not a heading\n- not a list\n```");
    expect(c).toEqual({ kind: "code", text: "# not a heading\n- not a list" });
  });

  it("does not turn a single wrapped sentence into several blocks", () => {
    expect(parseAnswer("A sentence that wraps\nonto a second line.")).toHaveLength(1);
  });
});
