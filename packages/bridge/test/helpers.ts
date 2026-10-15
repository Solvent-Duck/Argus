import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@argus/core";
import { parseConfig } from "../src/config.ts";

export const tmpRuns = () => mkdtempSync(join(tmpdir(), "argus-test-"));

export const testConfig = (runsDir: string) => ({
  ...parseConfig(["--fake", "--runs-dir", runsDir, "--no-stance"], { ARGUS_HOME: `${runsDir}/home` }),
  runsDir,
});

/** One recorded turn in which the agent asks a question, then answers. */
export const QUESTION_SCENARIO: AgentEvent[] = [
  { type: "system", subtype: "init", model: "fake-model", session_id: "sdk-1", _t: 0 },
  {
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          id: "tu1",
          name: "AskUserQuestion",
          input: {
            questions: [
              {
                question: "Which color?",
                header: "Color",
                multiSelect: false,
                options: [{ label: "Red" }, { label: "Blue" }],
              },
            ],
          },
        },
      ],
    },
    _t: 10,
  },
  {
    type: "argus",
    subtype: "control_request",
    id: "c1",
    kind: "question",
    tool: "AskUserQuestion",
    tool_use_id: "tu1",
    _t: 11,
  },
  {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "User answered: Blue" }] },
    _t: 20,
  },
  { type: "assistant", message: { content: [{ type: "text", text: "You picked Blue." }] }, _t: 30 },
  { type: "result", subtype: "success", result: "You picked Blue.", _t: 40 },
];

export function waitFor<T>(check: () => T | undefined | false, ms = 3000): Promise<T> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const v = check();
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error("timed out"));
      setTimeout(tick, 5);
    };
    tick();
  });
}
