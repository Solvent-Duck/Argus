import { type AnyZodRawShape, createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import {
  beginTaskShape,
  ENTITIES_TOOL,
  entitiesShape,
  FINDINGS_TOOL,
  findingsShape,
  MESSAGE_TOOL,
  messageShape,
  updateTaskShape,
  VIEW_TOOL,
  viewSpecSchema,
  visualInputShapes,
  visualKindOfTool,
  visualToolName,
} from "@argus/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { ARGUS_READ_ONLY, ARGUS_SERVER, type ArgusHooks, createArgusServer } from "../src/mcp/argus-server.ts";

async function connect(hooks?: ArgusHooks, server = createArgusServer(hooks)) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.instance.connect(a), client.connect(b)]);
  return client;
}

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0] as { text: string }).text;

const view = {
  id: "capex",
  title: "Capex by company",
  intent: "compare",
  fields: [
    { name: "company", type: "nominal" },
    { name: "capex", type: "quantitative", unit: "$B" },
  ],
  rows: [
    { company: "Exxon", capex: 30, ref: "https://example.com/capex" },
    { company: "Chevron", capex: 19, ref: "https://example.com/capex" },
  ],
};

describe("argus MCP server", () => {
  it("offers present_view, present_callout and the objects, each with an object input schema", async () => {
    const all = (await (await connect()).listTools()).tools;
    const tools = all.filter((t) => t.name.startsWith("present_"));
    expect(tools.map((t) => t.name).sort()).toEqual([
      "present_callout",
      "present_entities",
      "present_findings",
      "present_message",
      "present_view",
    ]);
    expect(all.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "begin_task",
        "update_task",
        "declare_claim",
        "cite_figure",
        "list_capabilities",
        "save_toolkit",
      ]),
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
    expect(visualKindOfTool(`mcp__${ARGUS_SERVER}__present_callout`)).toBe("callout");
    expect(ARGUS_READ_ONLY).toEqual(
      expect.arrayContaining([
        "mcp__argus__present_view",
        "mcp__argus__begin_task",
        "mcp__argus__update_task",
        ENTITIES_TOOL,
        FINDINGS_TOOL,
        MESSAGE_TOOL,
      ]),
    );
    expect(ARGUS_READ_ONLY).not.toContain("mcp__argus__save_toolkit");
    expect(visualToolName("bar")).toBe("mcp__argus__present_bar");
    expect(VIEW_TOOL).toBe(`mcp__${ARGUS_SERVER}__present_view`);
  });

  it("draws a view with the chosen mark and tells a revision from a new visual", async () => {
    const client = await connect();
    const first = await client.callTool({ name: "present_view", arguments: view });
    expect(first.isError).toBeFalsy();
    expect(text(first)).toBe('Shown on the canvas as bar (x: company, y: capex): "Capex by company" (capex).');
    const second = await client.callTool({ name: "present_view", arguments: { ...view, title: "Capex, revised" } });
    expect(text(second)).toMatch(/^Updated on the canvas as bar/);
    // another session starts fresh
    const other = await connect();
    expect(text(await other.callTool({ name: "present_view", arguments: view }))).toMatch(/^Shown/);
  });

  it("sends a broken rule back with the best fit", async () => {
    const client = await connect();
    const r = await client.callTool({ name: "present_view", arguments: { ...view, mark: "line" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(
      /^Not shown\. Fix and call again:\nmark: line needs a temporal or ordinal x; company is nominal/,
    );
    expect(text(r)).toMatch(/Best fit for this data: bar/);
  });

  it("reports a malformed call as an error rather than throwing", async () => {
    const client = await connect();
    const r = await client.callTool({ name: "present_callout", arguments: { id: "d", title: "Mix" } });
    expect(r.isError).toBe(true);
  });

  it("takes a row ref longer than the other cells may be", async () => {
    const client = await connect();
    const ref = `https://www.sec.gov/Archives/edgar/data/1234567/${"0".repeat(200 - 48)}`;
    expect(ref).toHaveLength(200);
    const rows = view.rows.map((r) => ({ ...r, ref }));
    const r = await client.callTool({ name: "present_view", arguments: { ...view, rows } });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toMatch(/^Shown on the canvas as bar/);
  });

  // The MCP SDK checks a call against the tool's input schema before the handler runs; these tools let their own
  // parser do it, so a call that breaks the schema still gets "Fix and call again" with one path: message per line.
  const SELF_CHECKED: [string, Record<string, unknown>, RegExp][] = [
    ["present_view", { ...view, title: "t".repeat(101) }, /^Not shown\. Fix and call again:\ntitle: /],
    [
      "present_view",
      { ...view, rows: [{ company: "c".repeat(121), capex: 3, ref: "https://example.com" }] },
      /^Not shown\. Fix and call again:\nrows\.0\.company: /,
    ],
    ["present_view", { id: "v", title: "No rows" }, /^Not shown\. Fix and call again:\nintent: [^\n]+\nfields: /],
    [
      "present_entities",
      { id: "p", title: "People", items: [{ id: "a", name: "A", attributes: { Prior: "p".repeat(81) } }] },
      /^Not shown\. Fix and call again:\nitems\.0\.attributes\.Prior: /,
    ],
    [
      "present_findings",
      { id: "f", title: "Flags", items: [{ id: "x", severity: "bad", statement: "s" }] },
      /^Not shown\. Fix and call again:\nitems\.0\.severity: /,
    ],
    ["present_message", { id: "m", to: [], ask: "Reply", body: "Hi" }, /^Not shown\. Fix and call again:\nto: /],
    ["present_callout", { id: "d", title: "Mix" }, /^Not shown\. Fix and call again:\n/],
    ["begin_task", { id: "Bad Id!", title: "T" }, /^Not started\. Fix and call again:\nid: /],
    ["update_task", { id: "dd", steps: { Legal: "finished" } }, /^Not updated\. Fix and call again:\nsteps\.Legal: /],
  ];
  it.each(SELF_CHECKED)("answers a %s call that breaks its schema in our format", async (name, args, error) => {
    const r = await (await connect()).callTool({ name, arguments: args });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(error);
    expect(text(r)).not.toMatch(/MCP error|Input validation error|"origin"/);
  });

  it("still describes every self-checked tool's input in full", async () => {
    const strict: [string, Record<string, unknown>][] = [
      ["present_view", viewSpecSchema.shape],
      ["present_callout", visualInputShapes.callout],
      ["present_entities", entitiesShape],
      ["present_findings", findingsShape],
      ["present_message", messageShape],
      ["begin_task", beginTaskShape],
      ["update_task", updateTaskShape],
    ];
    const reference = createSdkMcpServer({
      name: ARGUS_SERVER,
      tools: strict.map(([name, shape]) =>
        tool(name, "", shape as AnyZodRawShape, async () => ({ content: [] }), { alwaysLoad: true }),
      ),
    });
    const want = new Map((await (await connect(undefined, reference)).listTools()).tools.map((t) => [t.name, t]));
    const got = (await (await connect()).listTools()).tools.filter((t) => want.has(t.name));
    expect(got).toHaveLength(strict.length);
    for (const t of got) expect(t.inputSchema, t.name).toEqual(want.get(t.name)?.inputSchema);
    const rows = got.find((t) => t.name === "present_view")?.inputSchema.properties?.rows as {
      items: { properties: { ref: unknown }; additionalProperties: unknown };
    };
    expect(JSON.stringify(rows.items.properties.ref)).toContain('"maxLength":500');
    expect(JSON.stringify(rows.items.additionalProperties)).toContain('"maxLength":120');
  });

  it("merges list objects by id and says what each call changed", async () => {
    const client = await connect();
    const items = [
      { id: "a", name: "Acme", fit: { score: 80, why: "In band" } },
      { id: "b", name: "Beta", kind: "person", subtitle: "CEO, Beta" },
    ];
    const first = await client.callTool({ name: "present_entities", arguments: { id: "t", title: "Targets", items } });
    expect(text(first)).toBe('Added 2 (2 in the list): "Targets" (t).');
    const second = await client.callTool({
      name: "present_entities",
      arguments: { id: "t", title: "Targets", items: [{ id: "c", name: "Cora" }, items[0]], remove: ["b"] },
    });
    expect(text(second)).toBe('Added 1, revised 1, removed 1 (2 in the list): "Targets" (t).');
    const bad = await client.callTool({
      name: "present_findings",
      arguments: {
        id: "f",
        title: "Flags",
        items: [{ id: "x", severity: "high", statement: "s", evidence: ["nope"] }],
      },
    });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toMatch(/ref must be an http\(s\) URL/);
  });

  it("drafts a message and asks for a subject on email", async () => {
    const client = await connect();
    const msg = { id: "m", to: ["dana@x.example"], ask: "A call", body: "Hi Dana" };
    const noSubject = await client.callTool({ name: "present_message", arguments: msg });
    expect(noSubject.isError).toBe(true);
    expect(text(noSubject)).toMatch(/subject: an email needs a subject/);
    const ok = await client.callTool({ name: "present_message", arguments: { ...msg, subject: "Intro" } });
    expect(text(ok)).toMatch(/^Drafted on the canvas: "Intro" \(m, draft\)/);
    const again = await client.callTool({ name: "present_message", arguments: { ...msg, subject: "Intro" } });
    expect(text(again)).toMatch(/^Revised/);
  });

  it("returns a preset's outline and suggested views from begin_task", async () => {
    const client = await connect();
    const r = await client.callTool({
      name: "begin_task",
      arguments: { id: "src", title: "PT clinics", preset: "sourcing" },
    });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toMatch(/^Started "PT clinics" with 5 steps \(Criteria, Long list, Screen, Score, Shortlist\)/);
    expect(text(r)).toMatch(/Preset: Sourcing\./);
    expect(text(r)).toMatch(/- Shortlist \(lead\): present_entities/);
    const bad = await client.callTool({ name: "begin_task", arguments: { id: "x", title: "T", preset: "poetry" } });
    expect(bad.isError).toBe(true);
  });

  it("starts and updates a task, refusing updates to one it never began", async () => {
    const client = await connect();
    const unknown = await client.callTool({ name: "update_task", arguments: { id: "dd", steps: { Legal: "done" } } });
    expect(unknown.isError).toBe(true);
    expect(text(unknown)).toMatch(/Call begin_task/);
    const begin = await client.callTool({
      name: "begin_task",
      arguments: { id: "dd", title: "Acme diligence", outline: ["Financial", "Legal"] },
    });
    expect(text(begin)).toMatch(/^Started "Acme diligence" with 2 steps/);
    const ok = await client.callTool({
      name: "update_task",
      arguments: { id: "dd", steps: { Legal: "done" }, bottom_line: { line: "Clean so far", verdict: "go" } },
    });
    expect(ok.isError).toBeFalsy();
    const empty = await client.callTool({ name: "update_task", arguments: { id: "dd" } });
    expect(empty.isError).toBe(true);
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
