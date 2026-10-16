import { VISUAL_KINDS, visualKindOfTool, visualToolName } from "@argus/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { ARGUS_READ_ONLY, ARGUS_SERVER, type ArgusHooks, createArgusServer } from "../src/mcp/argus-server.ts";

async function connect(hooks?: ArgusHooks) {
  const server = createArgusServer(hooks);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.instance.connect(a), client.connect(b)]);
  return client;
}

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0] as { text: string }).text;

const bar = {
  id: "capex",
  title: "Capex by company",
  categories: ["Exxon", "Chevron"],
  series: [{ name: "2025", values: [30, 19], ref: "https://example.com/capex" }],
};

describe("argus MCP server", () => {
  it("offers one tool per visual kind, each with an object input schema", async () => {
    const all = (await (await connect()).listTools()).tools;
    const tools = all.filter((t) => t.name.startsWith("present_"));
    expect(tools.map((t) => t.name).sort()).toEqual(VISUAL_KINDS.map((k) => `present_${k}`).sort());
    expect(all.map((t) => t.name)).toEqual(
      expect.arrayContaining(["declare_claim", "cite_figure", "list_capabilities", "save_toolkit"]),
    );
    for (const t of tools) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.inputSchema).not.toHaveProperty("anyOf");
      expect(t.inputSchema.properties).not.toHaveProperty("kind");
      expect(t.inputSchema.required).toContain("id");
      expect(t.description).toMatch(/canvas/);
    }
  });

  it("names its tools the way the adapter will see them", async () => {
    const { tools } = await (await connect()).listTools();
    for (const t of tools.filter((x) => x.name.startsWith("present_")))
      expect(visualKindOfTool(`mcp__${ARGUS_SERVER}__${t.name}`)).not.toBeNull();
    expect(ARGUS_READ_ONLY).not.toContain("mcp__argus__save_toolkit");
    expect(visualToolName("bar")).toBe("mcp__argus__present_bar");
  });

  it("accepts a valid call and tells a revision from a new visual", async () => {
    const client = await connect();
    const first = await client.callTool({ name: "present_bar", arguments: bar });
    expect(first.isError).toBeFalsy();
    expect(text(first)).toBe('Shown on the canvas: "Capex by company" (capex).');
    const second = await client.callTool({ name: "present_bar", arguments: { ...bar, title: "Capex, revised" } });
    expect(text(second)).toBe('Updated on the canvas: "Capex, revised" (capex).');
    // another session starts fresh
    const other = await connect();
    expect(text(await other.callTool({ name: "present_bar", arguments: bar }))).toMatch(/^Shown/);
  });

  it("sends validation problems back to the agent", async () => {
    const client = await connect();
    const r = await client.callTool({
      name: "present_bar",
      arguments: { ...bar, series: [{ name: "2025", values: [30] }] },
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe("Not shown. Fix and call again:\nseries.0.values: has 1 values but there are 2 categories");
  });

  it("reports a malformed call as an error rather than throwing", async () => {
    const client = await connect();
    const r = await client.callTool({ name: "present_donut", arguments: { id: "d", title: "Mix" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/slices/);
  });

  it("acknowledges claims and figures", async () => {
    const client = await connect();
    expect(
      text(await client.callTool({ name: "declare_claim", arguments: { claim: "Brent stays above $80" } })),
    ).toMatch(/weigh/);
    const bad = await client.callTool({ name: "cite_figure", arguments: { label: "Brent" } });
    expect(bad.isError).toBe(true);
  });

  it("lists capabilities through the session's hook", async () => {
    const client = await connect({ capabilities: async () => ({ uncovered: ["mcp__linear__create_issue"] }) });
    const r = await client.callTool({ name: "list_capabilities", arguments: {} });
    expect(JSON.parse(text(r))).toEqual({ uncovered: ["mcp__linear__create_issue"] });
    const none = await (await connect()).callTool({ name: "list_capabilities", arguments: {} });
    expect(none.isError).toBe(true);
  });

  it("saves toolkit entries, and sends schema and validation problems back", async () => {
    const saved: unknown[] = [];
    const client = await connect({
      saveToolkit: (entries, replace) => {
        saved.push({ entries, replace });
        return { saved: 1, total: 3, file: "/home/.argus/toolkit.json" };
      },
    });
    const entry = { match: "mcp__linear__*", kind: "effect", icon: "ticket", label: "Linear · {input.title}" };
    const ok = await client.callTool({ name: "save_toolkit", arguments: { entries: [entry] } });
    expect(ok.isError).toBeFalsy();
    expect(text(ok)).toMatch(/^Saved 1 entry \(3 in the toolkit\)/);
    expect(saved).toEqual([{ entries: [{ ...entry }], replace: false }]);

    const bad = await client.callTool({
      name: "save_toolkit",
      arguments: { entries: [{ ...entry, icon: "rocket" }] },
    });
    expect(bad.isError).toBe(true);
    expect(saved).toHaveLength(1);
  });

  it("offers consult_agent only with a consult hook, and passes the answer or the refusal back", async () => {
    expect((await (await connect()).listTools()).tools.map((t) => t.name)).not.toContain("consult_agent");
    const asked: string[] = [];
    const client = await connect({
      consult: async (agent, question) => {
        asked.push(`${agent}: ${question}`);
        if (agent === "Nobody") throw new Error('There is no teammate called "Nobody".');
        return agent === "Slow" ? { text: "Slow did not answer in time.", ok: false } : { text: "42.", ok: true };
      },
    });
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("consult_agent");
    const ok = await client.callTool({
      name: "consult_agent",
      arguments: { agent: "Researcher", question: "What is it?" },
    });
    expect(text(ok)).toBe("42.");
    expect(ok.isError).toBeFalsy();
    const late = await client.callTool({
      name: "consult_agent",
      arguments: { agent: "Slow", question: "What is it?" },
    });
    expect(late.isError).toBe(true);
    const none = await client.callTool({
      name: "consult_agent",
      arguments: { agent: "Nobody", question: "What is it?" },
    });
    expect(text(none)).toMatch(/no teammate/);
    expect(asked).toEqual(["Researcher: What is it?", "Slow: What is it?", "Nobody: What is it?"]);
    expect(ARGUS_READ_ONLY).toContain(`mcp__${ARGUS_SERVER}__consult_agent`);
  });

  it("offers post_note and read_notes only with both note hooks", async () => {
    expect((await (await connect()).listTools()).tools.map((t) => t.name)).not.toContain("post_note");
    const posted: string[] = [];
    const client = await connect({
      postNote: (t) => {
        posted.push(t);
        return "Shared with 1 teammate.";
      },
      readNotes: () => "From Researcher:\nCATL leads.",
    });
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["post_note", "read_notes"]),
    );
    expect(text(await client.callTool({ name: "post_note", arguments: { text: "Cobalt bottoms in 2026." } }))).toBe(
      "Shared with 1 teammate.",
    );
    expect(text(await client.callTool({ name: "read_notes", arguments: {} }))).toContain("CATL leads.");
    expect(posted).toEqual(["Cobalt bottoms in 2026."]);
  });
});
