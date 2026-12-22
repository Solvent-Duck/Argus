import { describe, expect, it } from "vitest";
import { axesIn, clip, domainOf, figuresIn, parseLinks, promptTitle, saidIn, stripMarkers } from "../src/index.ts";

describe("what the person said", () => {
  it("leaves out the blocks a provider puts around a prompt", () => {
    expect(saidIn("<system-reminder>\nThe pull request was merged.\n</system-reminder>\n\n\nwhats next")).toBe(
      "whats next",
    );
    expect(
      saidIn(
        '<system-reminder>a</system-reminder>\nFix   the\ncart <side-sessions-event kind="x">b</side-sessions-event>',
      ),
    ).toBe("Fix the cart");
    // nothing of the person's: an event, or a command they ran themselves
    expect(saidIn("<system-reminder>a</system-reminder><side-sessions-event>b</side-sessions-event>")).toBe("");
    expect(saidIn("<bash-input>npm test</bash-input><bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>")).toBe(
      "",
    );
    expect(saidIn(undefined)).toBe("");
  });

  it("keeps markup the person pasted, and a prompt that only looks like a brief", () => {
    expect(saidIn("Why does <div class='a'>x</div> not center?")).toBe("Why does <div class='a'>x</div> not center?");
    expect(saidIn("Background (from the meeting): we need a cart")).toBe(
      "Background (from the meeting): we need a cart",
    );
  });

  it("takes the task from a brief another session wrote", () => {
    const brief =
      "Background (from the session that started this one):\nArgus is a visualizer.\nIt has hooks.\n\nTask:\nRun the pre-check and report.\n\n1. node --version";
    expect(saidIn(brief)).toBe("Run the pre-check and report. 1. node --version");
  });

  it("titles a prompt with the person's words, or with what it holds when there are none", () => {
    expect(promptTitle("<system-reminder>a</system-reminder> Merge it")).toBe("Merge it");
    expect(promptTitle("<bash-input>npm test</bash-input><bash-stdout>ok</bash-stdout>")).toBe("npm test ok");
    expect(promptTitle("x".repeat(300))).toHaveLength(120);
    expect(promptTitle(null)).toBe("");
  });
});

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
