import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentEvent, apply, freshState, parseJsonl } from "@argus/core";
import { describe, expect, it } from "vitest";
import { acpRuntime } from "../src/runtime/acp.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { loadAcpProviders, Providers } from "../src/runtime/providers.ts";
import { testConfig, tmpRuns, waitFor } from "./helpers.ts";

// A scripted stand-in speaks ACP; no real agent runs.
const AGENT = fileURLToPath(new URL("./fake-acp-agent.mjs", import.meta.url));
const manager = (command = [process.execPath, AGENT]) =>
  new SessionManager(testConfig(tmpRuns()), acpRuntime("Fake", command));
const isReq = (e: AgentEvent) => e.type === "argus" && e.subtype === "control_request";
const results = (evs: AgentEvent[]) =>
  evs.filter((e) => e.type === "result") as { result?: string; is_error?: boolean }[];

describe("an agent run over ACP", () => {
  it("runs a turn: asks before a command, runs it once allowed, and answers", async () => {
    const mgr = manager();
    const s = mgr.create("What is in this folder?");
    const req = (await waitFor(() => s.events.find(isReq))) as { id: string; tool: string; tool_use_id: string };
    expect(req).toMatchObject({ kind: "permission", tool: "Bash", input: { command: "ls" } });
    expect(s.status).toBe("requires_action");
    expect(s.respond(req.id, { kind: "permission", behavior: "allow" })).toBe(true);
    await waitFor(() => results(s.events).length === 1 && s.status === "idle");

    const S = freshState();
    for (const ev of parseJsonl(readFileSync(s.file, "utf8"))) apply(S, ev);
    expect(S.model).toBe("Fake One");
    const [call] = [...S.workById.values()];
    expect(call).toMatchObject({ tool: "Bash", label: "ls", status: "done", out: "note.txt", permission: "allowed" });
    // the call's id is one token, and the request sits on its card
    expect(req.tool_use_id).toMatch(/^call_\d+$/);
    expect(S.chat.at(-1)).toMatchObject({ kind: "answer", text: "There is one file: note.txt." });

    // a second turn in the same agent session
    s.send("Again");
    const again = (await waitFor(() => s.events.filter(isReq)[1])) as { id: string };
    s.respond(again.id, { kind: "permission", behavior: "deny", message: "Not now" });
    await waitFor(() => results(s.events).length === 2 && s.status === "idle");
    expect(results(s.events)[1]?.result).toBe("I did not run it.");
    s.close();
    mgr.closeAll();
  });

  it("stops a turn when asked", async () => {
    const mgr = manager();
    const s = mgr.create("Be slow about it");
    // once the agent has said something, it is mid-turn
    await waitFor(() => s.events.some((e) => e.type === "system" && e.subtype === "init"));
    await new Promise((r) => setTimeout(r, 150));
    await s.interrupt();
    await waitFor(() => results(s.events).length === 1 && s.status === "idle");
    expect(results(s.events)[0]).toMatchObject({ result: "I'll list the files." });

    // a stop that arrives before the agent has the turn still ends it
    const early = manager().create("Be slow about it");
    await waitFor(() => early.status === "running");
    await early.interrupt();
    await waitFor(() => results(early.events).length === 1 && early.status === "idle");
    early.close();
    mgr.closeAll();
  });

  it("says so when the agent dies or cannot be started", async () => {
    const dead = manager();
    const a = dead.create("Please crash");
    await waitFor(() => results(a.events).some((r) => r.is_error));
    expect(results(a.events).at(-1)?.result).toMatch(/Fake exited with code 3/);
    dead.closeAll();

    const missing = manager(["no-such-agent-binary-argus", "acp"]);
    const b = missing.create("Hello");
    await waitFor(() => results(b.events).some((r) => r.is_error));
    expect(results(b.events).at(-1)?.result).toMatch(/not installed or not on the PATH/);
    missing.closeAll();
  });
});

describe("providers", () => {
  it("offers Claude and Cursor, and what the user's file adds or changes", () => {
    const file = join(tmpRuns(), "acp.json");
    expect(loadAcpProviders(file).map((p) => p.id)).toEqual(["cursor"]);
    writeFileSync(
      file,
      JSON.stringify({
        gemini: { name: "Gemini CLI", command: ["gemini", "--experimental-acp"] },
        cursor: { command: ["/opt/cursor-agent", "acp"] },
        claude: { command: ["x"] },
        "Bad Id": { command: ["x"] },
        empty: { command: [] },
      }),
    );
    const p = new Providers(file);
    expect(p.list()).toEqual([
      { id: "claude", name: "Claude" },
      { id: "cursor", name: "cursor" },
      { id: "gemini", name: "Gemini CLI" },
    ]);
    expect(p.runtime("gemini")?.name).toBe("acp");
    expect(p.runtime("claude")).toBeUndefined();
    expect(p.runtime("nobody")).toBeUndefined();
    // a fake bridge has only Claude: every agent replays
    expect(new Providers(null).list()).toEqual([{ id: "claude", name: "Claude" }]);
  });
});
