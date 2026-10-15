import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type AgentEvent, WorkspaceTimeline } from "@argus/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { AgentLibrary, SEED_AGENTS, slugId } from "../src/runtime/library.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { identity } from "../src/runtime/workspace.ts";
import { createBridge } from "../src/server.ts";
import { QUESTION_SCENARIO, testConfig, tmpRuns, waitFor } from "./helpers.ts";

describe("agent library", () => {
  it("starts from the seeded specialists and persists changes", () => {
    const file = join(tmpRuns(), "agents.json");
    const lib = new AgentLibrary(file);
    expect(lib.list().map((a) => a.id)).toEqual(SEED_AGENTS.map((a) => a.id));
    const quant = lib.create({ name: "Quant Desk", role: "Prices options", instructions: "Use Black-Scholes." });
    expect(quant.id).toBe("quant-desk");
    expect(lib.update("quant-desk", { role: "Prices derivatives" })?.role).toBe("Prices derivatives");
    expect(lib.remove("reviewer")).toBe(true);
    const again = new AgentLibrary(file);
    expect(again.get("quant-desk")?.instructions).toBe("Use Black-Scholes.");
    expect(again.get("reviewer")).toBeUndefined();
    expect(() => lib.create({ name: "" })).toThrow();
  });

  it("makes readable unique ids", () => {
    expect(slugId("Research Lead!", [])).toBe("research-lead");
    expect(slugId("Analyst", ["analyst", "analyst-2"])).toBe("analyst-3");
  });

  it("tells each agent who it is and who else is on the team", () => {
    const [claude, researcher] = SEED_AGENTS;
    if (!claude || !researcher) throw new Error("seed agents missing");
    expect(identity({ ...claude, role: "" }, [{ ...claude, role: "" }])).toBe("");
    const text = identity(researcher, [claude, researcher]);
    expect(text).toContain("You are Researcher, finds and reads primary sources.");
    expect(text).toContain("The others: Claude (General assistant)");
    expect(text).toContain("Prefer primary sources");
  });
});

describe("multi-agent workspace", () => {
  it("runs each agent separately, tags their events, and prefixes their ids", async () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const ws = mgr.create("Pick a color", {}, [], { agents: ["researcher", "analyst"] });
    expect(ws.agents().map((a) => [a.id, a.libraryId])).toEqual([
      ["researcher", "researcher"],
      ["analyst", "analyst"],
    ]);
    const req = (await waitFor(() => ws.events.find((e) => e.type === "argus" && e.subtype === "control_request"))) as {
      id: string;
      agent: string;
    };
    expect(req.agent).toBe("researcher");
    expect(req.id).toBe("researcher.c1");
    expect(ws.status).toBe("requires_action");

    // the analyst works at the same time, on its own
    expect(ws.send("Crunch it", "next", [], "analyst")).toMatchObject({ agent: "analyst", turn: 1 });
    await waitFor(() =>
      ws.events.some((e) => e.agent === "analyst" && e.type === "argus" && e.subtype === "control_request"),
    );
    expect(ws.respond("researcher.c1", { kind: "question", answers: { "Which color?": "Blue" } })).toBe(true);
    expect(ws.respond("analyst.c1", { kind: "question", answers: { "Which color?": "Red" } })).toBe(true);
    await waitFor(() => ws.status === "idle");

    // one recording replays into one state per agent
    const tl = new WorkspaceTimeline();
    const { parseJsonl } = await import("@argus/core");
    tl.load(parseJsonl(readFileSync(ws.file, "utf8")));
    tl.seek(tl.total);
    expect(tl.roster.map((a) => a.name)).toEqual(["Researcher", "Analyst"]);
    expect(tl.agent("researcher").state.chat.some((m) => m.kind === "answer")).toBe(true);
    expect(tl.agent("analyst").state.chat.some((m) => m.kind === "answer")).toBe(true);
    expect(
      tl
        .thread()
        .filter((x) => x.item.kind === "user")
        .map((x) => x.agent),
    ).toEqual(["researcher", "analyst"]);
    ws.close();
  });

  it("keeps the team's order and sends the first message to the chosen agent", () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const ws = mgr.create("hi", { model: "haiku" }, [], { agents: ["claude", "researcher", "analyst"], to: "analyst" });
    expect(ws.agents().map((a) => a.id)).toEqual(["claude", "researcher", "analyst"]);
    const first = ws.events.find((e) => e.type === "argus" && e.subtype === "turn");
    expect(first?.agent).toBe("analyst");
    expect(ws.agent("analyst")?.model).toBe("haiku");
    ws.close();
  });

  it("adds, edits and removes agents mid-session", async () => {
    const mgr = new SessionManager(testConfig(tmpRuns()), fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const ws = mgr.create("hello");
    const added = ws.addAgent({ name: "Reviewer", role: "Checks work", instructions: "", color: "#c2410c" });
    expect(added.id).toBe("reviewer");
    expect(await ws.updateAgent("reviewer", { role: "Checks everything" })).toMatchObject({ restartNeeded: false });
    await waitFor(() => ws.status === "requires_action");
    expect(await ws.updateAgent("lead", { instructions: "Be brief." })).toMatchObject({ restartNeeded: true });
    ws.removeAgent("reviewer");
    expect(() => ws.removeAgent("lead")).toThrow(/at least one/);
    const rosters = ws.events.filter((e) => e.type === "argus" && e.subtype === "roster") as (AgentEvent & {
      agents: unknown[];
    })[];
    expect(rosters.map((r) => r.agents.length)).toEqual([1, 2, 2, 2, 1]);
    ws.close();
  });
});

describe("agents over HTTP", () => {
  let base = "";
  let token = "";
  let close: () => void;
  beforeAll(async () => {
    const cfg = testConfig(tmpRuns());
    const mgr = new SessionManager(cfg, fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const { server } = createBridge(cfg, mgr);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
    token = ((await (await fetch(`${base}/api/token`)).json()) as { token: string }).token;
    close = () => {
      mgr.closeAll();
      server.close();
    };
  });
  afterAll(() => close());
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", "x-argus-token": token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it("manages the library and a session's roster", async () => {
    const lib = (await (await fetch(`${base}/api/agents`)).json()) as { id: string }[];
    expect(lib.map((a) => a.id)).toContain("analyst");
    expect((await call("POST", "/api/agents", { name: "Quant", role: "Options", instructions: "" })).status).toBe(200);
    expect((await call("POST", "/api/agents", { name: "", bogus: 1 })).status).toBe(400);

    const { id } = (await (
      await call("POST", "/api/sessions", { prompt: "Pick a color", agents: ["claude", "quant"] })
    ).json()) as { id: string };
    expect((await (await fetch(`${base}/api/sessions/${id}/agents`)).json()) as unknown[]).toHaveLength(2);
    expect((await call("POST", `/api/sessions/${id}/agents`, { libraryId: "reviewer" })).status).toBe(200);
    expect((await call("PUT", `/api/sessions/${id}/agents/quant`, { role: "Prices options and futures" })).status).toBe(
      200,
    );
    const saved = (await (await call("POST", `/api/sessions/${id}/agents/quant/save`)).json()) as {
      id: string;
      role: string;
    };
    expect(saved).toMatchObject({ id: "quant", role: "Prices options and futures" });
    expect((await call("POST", `/api/sessions/${id}/messages`, { text: "hi", agent: "nobody" })).status).toBe(404);
    expect((await call("POST", `/api/sessions/${id}/messages`, { text: "hi", agent: "../x" })).status).toBe(400);
    expect((await call("DELETE", `/api/sessions/${id}/agents/reviewer`)).status).toBe(200);
  });
});
