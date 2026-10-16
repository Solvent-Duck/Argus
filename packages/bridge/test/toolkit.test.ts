import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentEvent, apply, freshState, parseJsonl, type ToolkitEntry } from "@argus/core";
import { describe, expect, it } from "vitest";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { ToolkitStore } from "../src/toolkit.ts";
import { testConfig, tmpRuns, waitFor } from "./helpers.ts";

const LINEAR: ToolkitEntry = { match: "mcp__linear__*", kind: "resource", icon: "ticket" };

describe("toolkit store", () => {
  it("merges project entries over user ones and saves into the user file", () => {
    const dir = tmpRuns();
    const project = join(dir, "argus.toolkit.json");
    writeFileSync(project, JSON.stringify([{ ...LINEAR, icon: "chat" }]));
    const store = new ToolkitStore(join(dir, "home", "toolkit.json"), project);
    expect(store.entries).toEqual([{ ...LINEAR, icon: "chat" }]);

    const changes: ToolkitEntry[][] = [];
    store.onChange((e) => changes.push(e));
    const r = store.save([LINEAR, { match: "skill:pdf", kind: "integration" }]);
    expect(r).toMatchObject({ saved: 2, total: 2 });
    expect(JSON.parse(readFileSync(join(dir, "home", "toolkit.json"), "utf8"))).toHaveLength(2);
    // the project still wins for linear
    expect(store.entries.find((e) => e.match === "mcp__linear__*")?.icon).toBe("chat");
    expect(changes).toHaveLength(1);
    expect(store.files).toHaveLength(2);
  });

  it("rejects invalid entries without writing, and skips an invalid file on load", () => {
    const dir = tmpRuns();
    const user = join(dir, "toolkit.json");
    const store = new ToolkitStore(user, join(dir, "none.json"));
    expect(() => store.save([{ match: "x", kind: "integration", icon: "rocket" }])).toThrow(/icon/);
    expect(existsSync(user)).toBe(false);

    mkdirSync(dir, { recursive: true });
    writeFileSync(user, JSON.stringify([{ match: "x", kind: "nope" }]));
    expect(new ToolkitStore(user, join(dir, "none.json")).entries).toEqual([]);
  });

  it("replaces everything only when asked", () => {
    const dir = tmpRuns();
    const store = new ToolkitStore(join(dir, "t.json"), join(dir, "p.json"));
    store.save([LINEAR]);
    store.save([{ match: "skill:pdf", kind: "integration" }]);
    expect(store.entries).toHaveLength(2);
    store.save([{ match: "skill:pdf", kind: "integration" }], { replace: true });
    expect(store.entries.map((e) => e.match)).toEqual(["skill:pdf"]);
  });
});

const fixture = () =>
  parseJsonl(
    readFileSync(fileURLToPath(new URL("../../../fixtures/sessions/toolkit-setup.jsonl", import.meta.url)), "utf8"),
  );
const isReq = (kind: string) => (e: AgentEvent) =>
  e.type === "argus" && e.subtype === "control_request" && (e as { kind?: string }).kind === kind;

describe("/setup on the fake runtime", () => {
  it("round-trips an elicitation, saves the approved toolkit, and redraws earlier calls", async () => {
    const runs = tmpRuns();
    const cfg = testConfig(runs);
    const mgr = new SessionManager(cfg, fakeRuntime({ "toolkit-setup": fixture() }, { speed: 1000 }));
    const s = mgr.create("toolkit-setup: find the open login bugs in Linear");

    const el = (await waitFor(() => s.events.find(isReq("elicitation")))) as {
      id: string;
      meta: Record<string, unknown>;
    };
    expect(el.meta).toMatchObject({ serverName: "linear", mode: "form" });
    expect(s.respond(el.id, { kind: "elicitation", action: "accept", content: { team: "ENG" } })).toBe(true);
    await waitFor(() => s.status === "idle");

    s.send("/setup");
    const perm = (await waitFor(() => s.events.find(isReq("permission")))) as { id: string; tool: string };
    expect(perm.tool).toBe("mcp__argus__save_toolkit");
    expect(existsSync(cfg.toolkitFile)).toBe(false);
    s.respond(perm.id, { kind: "permission", behavior: "allow" });
    await waitFor(() => s.events.filter((e) => e.type === "result").length === 2);
    await waitFor(() => s.status === "idle");
    s.close();
    mgr.closeAll();

    // saved where fake sessions save, never the real user toolkit
    expect(cfg.toolkitFile.startsWith(runs)).toBe(true);
    expect(JSON.parse(readFileSync(cfg.toolkitFile, "utf8")).map((e: ToolkitEntry) => e.match)).toEqual([
      "mcp__linear__*",
      "mcp__linear__create_issue",
      "skill:pdf",
    ]);
    const kits = s.events.filter((e) => e.type === "argus" && e.subtype === "toolkit") as { entries: unknown[] }[];
    expect(kits.map((k) => k.entries.length)).toEqual([0, 3]);

    const S = freshState();
    for (const ev of parseJsonl(readFileSync(s.file, "utf8"))) apply(S, ev);
    expect(S.workById.get("w:toolu_lin1")).toMatchObject({
      icon: "ticket",
      label: "Linear · login",
      out: "2 issues · first ENG-412",
      urls: ["https://linear.app/acme/issue/ENG-412"],
    });
    expect(S.controls.get("lead.c1")?.response).toMatchObject({ kind: "elicitation", action: "accept" });
  });

  it("gives each agent capabilities through its own argus server", async () => {
    const runs = tmpRuns();
    const mgr = new SessionManager(testConfig(runs), fakeRuntime({ "toolkit-setup": fixture() }, { speed: 1000 }));
    const s = mgr.create("toolkit-setup: find the open login bugs in Linear");
    await waitFor(() => s.runnerOf(s.lead)?.init);
    const hooks = (
      s as unknown as {
        hooksFor(agent: string, r: () => unknown): { capabilities(): Promise<Record<string, unknown>> };
      }
    ).hooksFor(s.lead, () => s.runnerOf(s.lead));
    const caps = await hooks.capabilities();
    expect(caps.uncovered).toEqual(["mcp__linear__search_issues", "mcp__linear__create_issue", "skill:pdf"]);
    expect(caps.entryRules).toMatchObject({ icons: expect.arrayContaining(["ticket"]) });
    s.close();
    mgr.closeAll();
  });
});
