import { describe, expect, it } from "vitest";
import { splitLead } from "./lead.ts";

describe("splitLead", () => {
  it("takes the opening paragraph as the blurb", () => {
    expect(splitLead("Short answer here.\n\n## Detail\n\nMore.")).toEqual({
      lead: "Short answer here.",
      rest: "## Detail\n\nMore.",
    });
  });

  it("falls back to the paragraph under a Bottom line heading", () => {
    const { lead, rest } = splitLead("# Title\n\nPreamble.\n\n## Bottom line\n\nThe gist.\n\n## Why\n\nBecause.");
    expect(lead).toBe("The gist.");
    expect(rest).toBe("# Title\n\nPreamble.\n\n## Why\n\nBecause.");
  });

  it("handles a heading that shares its block with the paragraph", () => {
    expect(splitLead("# T\n\n## Summary\nThe gist.").lead).toBe("The gist.");
  });

  it("never takes a list or heading as the blurb", () => {
    expect(splitLead("- a\n- b").lead).toBe("");
  });
});
