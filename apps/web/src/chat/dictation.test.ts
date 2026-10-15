import { describe, expect, it } from "vitest";
import { mergeDictation, webSpeechTranscriber } from "./dictation.ts";

describe("mergeDictation", () => {
  it("returns the typed text when nothing was heard", () => {
    expect(mergeDictation("hello", "", " ")).toBe("hello");
  });
  it("starts from empty without a leading space", () => {
    expect(mergeDictation("", "run the tests", "")).toBe("run the tests");
  });
  it("adds one space after typed text, none after existing whitespace", () => {
    expect(mergeDictation("fix this:", "the bug", "")).toBe("fix this: the bug");
    expect(mergeDictation("fix this:\n", "the bug", "")).toBe("fix this:\nthe bug");
  });
  it("appends interim words after the settled ones", () => {
    expect(mergeDictation("", "run the", "tests now")).toBe("run the tests now");
  });
});

describe("webSpeechTranscriber", () => {
  it("is null where the browser has no recognizer", () => {
    expect(webSpeechTranscriber()).toBeNull();
  });
});
