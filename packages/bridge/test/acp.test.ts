import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentEvent, apply, freshState, parseJsonl } from "@argus/core";
import { describe, expect, it } from "vitest";
import { serveArgus } from "../src/mcp/http.ts";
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

describe("what an ACP agent gets from Argus", () => {
  /** The agent's last answer, once it has given `n` of them. */
  const answer = async (s: { events: AgentEvent[]; status: string }, n: number) => {
    await waitFor(() => results(s.events).length === n && s.status === "idle");
    return String(results(s.events).at(-1)?.result);
  };
  type Echo = { opened: string; mode: string; model: string; mcp: boolean; prompt: { type: string; text?: string }[] };
  const echo = async (s: { events: AgentEvent[]; status: string }, n: number) => JSON.parse(await answer(s, n)) as Echo;

  it("draws on the canvas with Argus's own tools, without asking", async () => {
    const mgr = manager();
    const s = mgr.create("Please draw");
    expect(await answer(s, 1)).toBe("asked: yes");
    expect(s.events.some(isReq)).toBe(false);
    const S = freshState();
    for (const ev of parseJsonl(readFileSync(s.file, "utf8"))) apply(S, ev);
    expect(JSON.stringify([...S.visuals.values()])).toContain("Drawn over MCP");
    mgr.closeAll();
  });

  it("is told how to work before the first prompt only, which the transcript does not show", async () => {
    const mgr = manager();
    const s = mgr.create("echo one", {}, [], {
      roster: [{ name: "Ada", role: "Reviewer", instructions: "Be kind.", color: "#000" }],
    });
    const one = await echo(s, 1);
    expect(one).toMatchObject({ opened: "new", mcp: true });
    expect(one.prompt).toHaveLength(2);
    expect(one.prompt[0]?.text).toContain("You are Ada, reviewer.");
    expect(one.prompt[0]?.text).toContain("Be kind.");
    expect(one.prompt[1]?.text).toBe("echo one");
    s.send("echo two");
    expect((await echo(s, 2)).prompt.map((p) => p.text)).toEqual(["echo two"]);
    const turns = s.events.filter((e) => e.type === "argus" && e.subtype === "turn") as { text?: string }[];
    expect(turns.map((e) => e.text)).toEqual(["echo one", "echo two"]);
    mgr.closeAll();
  });

  it("takes the model and the permission mode, when it starts and while it runs", async () => {
    const mgr = manager();
    const s = mgr.create("echo", { model: "m2", permissionMode: "plan" });
    expect(await echo(s, 1)).toMatchObject({ model: "m2", mode: "plan" });
    expect(await s.supportedModels()).toEqual([
      { value: "m1", displayName: "Fake One" },
      { value: "m2", displayName: "Fake Two" },
    ]);
    await s.setModel("m1");
    await s.setPermissionMode("acceptEdits");
    s.send("echo");
    expect(await echo(s, 2)).toMatchObject({ model: "m1", mode: "agent" });
    // edits go ahead without a card; back on "ask", they wait for one
    s.send("edit it");
    expect(await answer(s, 3)).toBe("edit: yes");
    expect(s.events.some(isReq)).toBe(false);
    await s.setPermissionMode("default");
    s.send("edit it");
    const req = (await waitFor(() => s.events.find(isReq))) as { id: string };
    s.respond(req.id, { kind: "permission", behavior: "deny", message: "No" });
    expect(await answer(s, 4)).toBe("edit: no");
    mgr.closeAll();
  });

  it("picks its own session up again, without saying the history twice or the instructions again", async () => {
    const mgr = manager();
    const s = mgr.create("echo");
    await echo(s, 1);
    s.close();
    const again = mgr.resume(s.id);
    again.send("echo more");
    const e = await echo(again, 2);
    expect(e.opened).toBe("load fake-session");
    expect(e.prompt.map((p) => p.text)).toEqual(["echo more"]);
    expect(JSON.stringify(again.events)).not.toContain("Said before.");
    mgr.closeAll();
  });

  it("starts a new session, told what was said, for a fork or a session it no longer has", async () => {
    const mgr = manager();
    const s = mgr.create("echo the first question");
    await echo(s, 1);
    s.close();
    const fork = mgr.fork(s.id);
    fork.send("echo branch");
    const branched = await echo(fork, 2);
    expect(branched.opened).toBe("new");
    expect(branched.prompt[0]?.text).toContain("User: echo the first question");
    fork.close();
    process.env.FAKE_ACP_LOAD = "no";
    try {
      const again = mgr.resume(s.id);
      again.send("echo more");
      const e = await echo(again, 2);
      expect(e.opened).toBe("new");
      expect(e.prompt[0]?.text).toContain("User: echo the first question");
    } finally {
      delete process.env.FAKE_ACP_LOAD;
    }
    mgr.closeAll();
  });

  it("serves its tools to that agent alone", async () => {
    const http = await serveArgus({});
    const post = (authorization?: string) =>
      fetch(http.url, { method: "POST", headers: authorization ? { authorization } : {}, body: "{}" }).then(
        (r) => r.status,
      );
    expect(await post()).toBe(401);
    expect(await post("Bearer wrong")).toBe(401);
    expect(await post(`Bearer ${http.token}`)).not.toBe(401);
    http.close();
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
