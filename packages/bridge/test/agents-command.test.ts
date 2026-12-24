import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent } from "@argus/core";
import { afterEach, describe, expect, it } from "vitest";
import { lastResult, run } from "../src/agents.ts";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { createBridge } from "../src/server.ts";
import { QUESTION_SCENARIO, testConfig, tmpRuns, waitFor } from "./helpers.ts";

// The command against a real bridge; the agents it starts are the scripted ACP stand-in, never a real one.
const AGENT = fileURLToPath(new URL("./fake-acp-agent.mjs", import.meta.url));
let close = () => {};
afterEach(() => close());

async function setup() {
  const runs = tmpRuns();
  const cfg = { ...testConfig(runs), runtime: "sdk" as const, distillOn: false };
  mkdirSync(cfg.argusHome, { recursive: true });
  writeFileSync(
    join(cfg.argusHome, "acp.json"),
    JSON.stringify({ cursor: { name: "Cursor", command: [process.execPath, AGENT] } }),
  );
  const mgr = new SessionManager(cfg, fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
  const { server } = createBridge(cfg, mgr);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  close = () => {
    mgr.closeAll();
    server.close();
  };
  const said: string[] = [];
  const project = tmpRuns();
  const io = {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    cwd: project,
    say: (l: string) => said.push(l),
    every: 10,
  };
  return { mgr, io, said, project, go: (...args: string[]) => run(args, io) };
}
const ask = (evs: readonly AgentEvent[]) =>
  evs.find((e) => e.type === "argus" && e.subtype === "control_request") as { id: string } | undefined;

describe("starting agents from a command", () => {
  it("starts several on one task, in the folder it runs in, and leaves the open session alone", async () => {
    const { mgr, said, project, go } = await setup();
    const mine = mgr.create("Pick a color");
    await waitFor(() => ask(mine.events));
    mine.respond(ask(mine.events)?.id ?? "", { kind: "question", answers: { "Which color?": "Blue" } });
    await waitFor(() => mine.status === "idle");

    expect(await go("start", "cursor", "--count", "2", "--task", "Totals", "--parent", mine.id, "echo hello")).toBe(0);
    const ids = said.map((l) => l.split("\t")[0] ?? "");
    expect(said.map((l) => l.split("\t")[1])).toEqual(["Cursor 1", "Cursor 2"]);
    for (const id of ids)
      expect(mgr.list().find((s) => s.id === id)).toMatchObject({
        cwd: project,
        task: "Totals",
        parent: mine.id,
        provider: "cursor",
      });
    // an idle session is closed when another takes its place on the page: these do not take it
    expect(mgr.active).toBe(mine);
    expect(mine.closed).toBe(false);

    said.length = 0;
    expect(await go("wait", ...ids)).toBe(0);
    expect(said.filter((l) => l.includes(" finished\n") && l.includes("hello"))).toHaveLength(2);
    // another turn, and what it said to that one
    said.length = 0;
    expect(await go("say", ids[0] ?? "", "echo again", "--wait")).toBe(0);
    expect(said.join("")).toContain("echo again");
    await go("stop", ...ids);
    expect(mgr.openIds()).toEqual([mine.id]);
  });

  it("gives each its own task, says who waits for you, and never answers for you", async () => {
    const { mgr, said, go } = await setup();
    await go("start", "cursor", "What is here?", "echo two");
    const [first = "", second = ""] = said.map((l) => l.split("\t")[0] ?? "");
    said.length = 0;
    expect(await go("wait", first, second, "--timeout", "1")).toBe(2);
    expect(said.join("\n")).toMatch(/Cursor 1 \(.*\) is waiting for you in Argus/);
    expect(said.join("\n")).toContain("echo two");
    const s = mgr.get(first);
    expect(s?.status).toBe("requires_action");
    s?.respond(ask(s.events)?.id ?? "", { kind: "permission", behavior: "allow" });
    said.length = 0;
    expect(await go("wait", first)).toBe(0);
    expect(said.join("")).toContain("There is one file: note.txt.");
  });

  it("says when one failed, and what is wrong with a request", async () => {
    const { io, go } = await setup();
    expect(await go("start", "cursor", "Please crash", "--wait")).toBe(1);
    await expect(go("start", "nobody", "Hi")).rejects.toThrow(/cannot start "nobody"\. It has: claude, cursor, codex/);
    await expect(go("start", "cursor", "--count", "9", "Hi")).rejects.toThrow(/1 to 8/);
    await expect(go("start", "cursor", "--count", "3", "a", "b")).rejects.toThrow(/one for each/);
    await expect(go("start", "cursor", "--cwd", "/no/such/folder", "Hi")).rejects.toThrow(/There is no folder/);
    await expect(go("wait", "nothing-here")).rejects.toThrow(/no session/);
    await expect(run(["list"], { ...io, url: "http://localhost:9" })).rejects.toThrow(/not running/);
  });

  it("reads the last turn's result, not an earlier one's", () => {
    const turn = { type: "argus", subtype: "turn", turn: 1, text: "x" } as AgentEvent;
    const result = { type: "result", result: "Done." } as AgentEvent;
    expect(lastResult([turn, result])).toEqual({ text: "Done.", failed: false });
    expect(lastResult([turn, result, turn])).toBeNull();
  });
});
