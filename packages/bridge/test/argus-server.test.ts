import { VISUAL_KINDS, visualKindOfTool, visualToolName } from "@argus/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { ARGUS_SERVER, createArgusServer } from "../src/mcp/argus-server.ts";

async function connect() {
  const server = createArgusServer();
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
    const { tools } = await (await connect()).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(VISUAL_KINDS.map((k) => `present_${k}`).sort());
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
    for (const t of tools) expect(visualKindOfTool(`mcp__${ARGUS_SERVER}__${t.name}`)).not.toBeNull();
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
});
