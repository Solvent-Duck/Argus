import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseJsonl } from "../src/index.ts";

export const sampleRun = () =>
  parseJsonl(
    readFileSync(fileURLToPath(new URL("../../../fixtures/runs/sample-oil-gas.jsonl", import.meta.url)), "utf8"),
  );

/** A real two-turn Agent SDK session (Haiku): web search, an AskUserQuestion round trip, a follow-up. */
export const questionSession = () =>
  parseJsonl(
    readFileSync(
      fileURLToPath(new URL("../../../fixtures/sessions/question-multiturn.jsonl", import.meta.url)),
      "utf8",
    ),
  );

export const loadSession = (name: string) =>
  parseJsonl(readFileSync(fileURLToPath(new URL(`../../../fixtures/sessions/${name}.jsonl`, import.meta.url)), "utf8"));
