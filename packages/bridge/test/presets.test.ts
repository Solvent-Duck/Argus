import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Preset, presetSchema } from "@argus/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { ARGUS_READ_ONLY, type ArgusHooks, createArgusServer } from "../src/mcp/argus-server.ts";
import { PresetStore } from "../src/presets.ts";
import { tmpRuns } from "./helpers.ts";

const icMemo: Preset = presetSchema.parse({
  id: "ic-memo",
  title: "IC memo",
  use: "The memo for investment committee.",
  outline: ["Thesis", "Returns", "Ask"],
  bottomLine: "The ask and the expected return.",
  verdict: true,
  panels: [{ name: "Thesis", lead: true, tool: "present_callout", why: "The argument.", fill: "tone decision" }],
  tips: [],
});

async function connect(hooks?: ArgusHooks) {
  const server = createArgusServer(hooks);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.instance.connect(a), client.connect(b)]);
  return client;
}
const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0] as { text: string }).text;

describe("PresetStore", () => {
  it("saves, merges by id with the project winning, and skips a file that fails validation", () => {
    const dir = tmpRuns();
    const store = new PresetStore(join(dir, "presets.json"), join(dir, "argus.presets.json"));
    const seen: number[] = [];
    store.onChange((p) => seen.push(p.length));
    expect(store.save([icMemo])).toMatchObject({ saved: 1, total: 1 });
    expect(JSON.parse(readFileSync(join(dir, "presets.json"), "utf8"))[0].id).toBe("ic-memo");
    writeFileSync(join(dir, "argus.presets.json"), JSON.stringify([{ ...icMemo, title: "IC memo (project)" }]));
    store.reload();
    expect(store.presets.map((p) => p.title)).toEqual(["IC memo (project)"]);
    expect(store.files).toHaveLength(2);
    writeFileSync(join(dir, "argus.presets.json"), JSON.stringify([{ id: "broken" }]));
    store.reload();
    expect(store.presets.map((p) => p.title)).toEqual(["IC memo"]);
    expect(seen).toEqual([1, 1, 1]);
    expect(() => store.save([{ ...icMemo, panels: [] }])).toThrow(/panels/);
  });
});

describe("argus server presets", () => {
  it("begins a task with a team preset, and lists every preset when one is unknown", async () => {
    const client = await connect({ presets: () => [icMemo] });
    const r = await client.callTool({
      name: "begin_task",
      arguments: { id: "m", title: "Acme memo", preset: "ic-memo" },
    });
    expect(text(r)).toMatch(/^Started "Acme memo" with 3 steps \(Thesis, Returns, Ask\)/);
    expect(text(r)).toMatch(/Preset: IC memo\./);
    const bad = await client.callTool({ name: "begin_task", arguments: { id: "x", title: "X", preset: "poetry" } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toMatch(/"poetry" is not a preset here; use one of research, financials, .*, email, ic-memo/);
  });

  it("saves presets through the session's hook, only after the user approves", async () => {
    const saved: unknown[] = [];
    const client = await connect({
      savePresets: (p) => {
        saved.push(p);
        return { saved: 1, total: 1, file: "/tmp/presets.json" };
      },
    });
    const r = await client.callTool({ name: "save_presets", arguments: { presets: [icMemo] } });
    expect(text(r)).toMatch(/^Saved 1 preset \(1 for the team\)/);
    expect(saved).toHaveLength(1);
    expect(ARGUS_READ_ONLY).not.toContain("mcp__argus__save_presets");
    const none = await (await connect()).callTool({ name: "save_presets", arguments: { presets: [icMemo] } });
    expect(none.isError).toBe(true);
  });
});
