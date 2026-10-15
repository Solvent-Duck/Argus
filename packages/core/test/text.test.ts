import { describe, expect, it } from "vitest";
import { axesIn, clip, domainOf, figuresIn, parseLinks, stripMarkers } from "../src/index.ts";

describe("parseLinks", () => {
  it("reads the Links: JSON array Claude Code embeds in WebSearch results", () => {
    const raw =
      'Web search results\n\nLinks: [{"title":"A [b] \\"c\\"","url":"https://a.com/x"},{"title":"B","url":"https://www.b.org"}]\n\nSummary';
    expect(parseLinks(raw)).toEqual([
      { url: "https://a.com/x", title: 'A [b] "c"' },
      { url: "https://www.b.org", title: "B" },
    ]);
  });
  it("accepts array content blocks", () => {
    expect(parseLinks([{ type: "text", text: 'Links: [{"title":"T","url":"https://t.dev"}]' }])).toHaveLength(1);
  });
  it("falls back to bare URLs when the format changes", () => {
    expect(parseLinks("see https://x.com/a and https://x.com/a and (https://y.com/b)")).toEqual([
      { url: "https://x.com/a", title: "x.com" },
      { url: "https://y.com/b", title: "y.com" },
    ]);
  });
});

describe("markers", () => {
  const text = "Intro\n[[axis: Oil stays above $80]]\nBody\n\n\n[[fig: Q4 Brent | $105/b | https://eia.gov/steo]]";
  it("finds axes and figures", () => {
    expect(axesIn(text)).toEqual(["Oil stays above $80"]);
    expect(figuresIn(text)).toEqual([{ label: "Q4 Brent", value: "$105/b", ref: "https://eia.gov/steo" }]);
  });
  it("strips them from reader-facing text", () => {
    expect(stripMarkers(text)).toBe("Intro\n\nBody");
  });
});

describe("helpers", () => {
  it("domainOf handles urls, files and junk", () => {
    expect(domainOf("https://www.eia.gov/a")).toBe("eia.gov");
    expect(domainOf("file:/tmp/report.csv")).toBe("report.csv");
    expect(domainOf("not a url")).toBe("not a url");
  });
  it("clip collapses whitespace and ellipsizes", () => {
    expect(clip("a  b\n c", 10)).toBe("a b c");
    expect(clip("abcdefghij", 5)).toBe("abcd…");
  });
});
