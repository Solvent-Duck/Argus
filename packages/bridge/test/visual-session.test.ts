import { MARKER_INSTRUCTIONS, VISUAL_INSTRUCTIONS, VISUAL_KINDS, visualToolName } from "@argus/core";
import { describe, expect, it } from "vitest";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import type { Runtime, RuntimeInit } from "../src/runtime/types.ts";
import { QUESTION_SCENARIO, testConfig, tmpRuns } from "./helpers.ts";

describe("a new session", () => {
  it("is offered the visual tools, allowed to use them, and told when to", () => {
    const inner = fakeRuntime(QUESTION_SCENARIO, { speed: 1000 });
    let seen: RuntimeInit | undefined;
    const runtime: Runtime = {
      name: "fake",
      start: (init) => {
        seen = init;
        return inner.start(init);
      },
    };
    const mgr = new SessionManager(testConfig(tmpRuns()), runtime);
    const s = mgr.create("Compare two things");
    s.close();

    const o = seen?.options;
    expect(o?.mcpServers?.argus).toMatchObject({ type: "sdk", name: "argus" });
    for (const k of VISUAL_KINDS) expect(o?.allowedTools).toContain(visualToolName(k));
    expect(o?.appendSystemPrompt).toContain(MARKER_INSTRUCTIONS);
    expect(o?.appendSystemPrompt).toContain(VISUAL_INSTRUCTIONS);
  });

  it("gets its own server, so revisions are tracked per session", () => {
    const servers: unknown[] = [];
    const inner = fakeRuntime(QUESTION_SCENARIO, { speed: 1000 });
    const runtime: Runtime = {
      name: "fake",
      start: (init) => {
        servers.push(init.options.mcpServers?.argus);
        return inner.start(init);
      },
    };
    const mgr = new SessionManager(testConfig(tmpRuns()), runtime);
    mgr.create("one").close();
    mgr.create("two").close();
    expect(servers).toHaveLength(2);
    expect(servers[0]).not.toBe(servers[1]);
  });
});
