import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type AgentEvent, apply, freshState, parseJsonl } from "@argus/core";
import { describe, expect, it } from "vitest";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { testConfig, tmpRuns, waitFor } from "./helpers.ts";

const fixture = () =>
  parseJsonl(
    readFileSync(fileURLToPath(new URL("../../../fixtures/sessions/subagents.jsonl", import.meta.url)), "utf8"),
  );
const isTask = (subtype: string, taskId: string) => (e: AgentEvent) =>
  e.type === "system" && e.subtype === subtype && (e as { task_id?: string }).task_id === taskId;

describe("stopping sub-agents on the fake runtime", () => {
  it("stops a background sub-agent: its remaining work is skipped and it ends as stopped", async () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime({ subagents: fixture() }, { speed: 4 }));
    const s = mgr.create("subagents: who supplies EV batteries?");
    await waitFor(() => s.events.find(isTask("task_progress", "task_bg")), 10_000);
    await s.stopTask("task_bg");
    await waitFor(() => s.status === "idle", 10_000);
    s.close();
    mgr.closeAll();

    const stopped = s.events.filter(isTask("task_notification", "task_bg"));
    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toMatchObject({ status: "stopped" });
    // the fetch it had not made yet never happens, and no second result is sent for its call
    const blocks = s.events.flatMap(
      (e) => ((e as { message?: { content?: unknown } }).message?.content ?? []) as unknown[],
    );
    expect(blocks.some((b) => (b as { id?: string }).id === "toolu_f2")).toBe(false);
    expect(blocks.filter((b) => (b as { tool_use_id?: string }).tool_use_id === "toolu_agent_bg")).toHaveLength(1);

    const S = freshState();
    for (const ev of s.events) apply(S, ev);
    expect(S.tasks.get("toolu_agent_bg")).toMatchObject({ status: "stopped", background: true });
    expect(S.phase).toBe("done");
  });

  it("refuses to stop a task for an agent that is not running", async () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime({ subagents: fixture() }, { speed: 1000 }));
    const s = mgr.create("subagents: go");
    await expect(s.stopTask("task_bg", "nobody")).rejects.toThrow(/not running/);
    s.close();
    mgr.closeAll();
  });
});
