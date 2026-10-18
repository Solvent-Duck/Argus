import { describe, expect, it } from "vitest";
import { parseBlocks } from "./markdown.tsx";

describe("parseBlocks", () => {
  it("reads a pipe table instead of running its rows into a paragraph", () => {
    const blocks = parseBlocks(
      [
        "## Funding",
        "| Round | Date | Amount |",
        "|---|---|---|",
        "| Pre-seed | May 2021 | $2.5M |",
        "| Series B1 | Jul 2026 | $70M |",
        "",
        "The rounds add up to about $188M.",
      ].join("\n"),
    );
    expect(blocks.map((b) => b.type)).toEqual(["h", "table", "p"]);
    const t = blocks[1];
    expect(t?.type === "table" && t.head).toEqual(["Round", "Date", "Amount"]);
    expect(t?.type === "table" && t.rows).toEqual([
      ["Pre-seed", "May 2021", "$2.5M"],
      ["Series B1", "Jul 2026", "$70M"],
    ]);
  });

  it("leaves a line with a pipe but no separator as text", () => {
    expect(parseBlocks("a | b").map((b) => b.type)).toEqual(["p"]);
  });
});
