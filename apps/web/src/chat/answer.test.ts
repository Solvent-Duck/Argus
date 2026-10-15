import { describe, expect, it } from "vitest";
import { parseAnswer } from "./answer.ts";

describe("parseAnswer", () => {
  it("splits sentences and keeps their citations", () => {
    const [p] = parseAnswer("Brent is **high** ([EIA](https://eia.gov/a)). Stocks lag. See [IEA](https://iea.org/b).");
    expect(p).toHaveLength(3);
    expect(p?.[0]?.urls).toEqual(["https://eia.gov/a"]);
    expect(p?.[0]?.parts).toContainEqual({ kind: "strong", text: "high" });
    expect(p?.[1]?.urls).toEqual([]);
    expect(p?.[2]?.parts.at(-2)).toEqual({ kind: "cite", label: "IEA", url: "https://iea.org/b" });
  });

  it("splits paragraphs on blank lines", () => {
    expect(parseAnswer("One.\n\nTwo.\n\n\n")).toHaveLength(2);
  });

  it("does not turn non-http links into citations", () => {
    const [p] = parseAnswer("A [x](javascript:alert(1)) link.");
    expect(p?.[0]?.urls).toEqual([]);
  });

  it("keeps list lines on their own lines", () => {
    expect(parseAnswer("1) BLUE HERON\n2) Red\n3) 405")).toHaveLength(3);
    expect(parseAnswer("Intro line\n- first\n- second")).toHaveLength(3);
    expect(parseAnswer("A sentence that wraps\nonto a second line.")).toHaveLength(1);
  });
});
