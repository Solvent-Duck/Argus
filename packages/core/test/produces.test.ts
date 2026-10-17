import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  chooseView,
  ENTITIES_TOOL,
  type EntityVisual,
  FINDINGS_TOOL,
  freshState,
  MESSAGE_TOOL,
  normalizeSeverity,
  type Produces,
  parseObject,
  parseToolkit,
  produce,
  producesSchema,
  type ToolkitEntry,
  VIEW_TOOL,
} from "../src/index.ts";

const crm: Produces = producesSchema.parse({
  object: "entities",
  id: "crm-companies",
  title: "CRM · {input.query}",
  items: "result.companies",
  item: {
    id: "{item.domain}",
    name: "{item.name}",
    subtitle: "{item.industry} · {item.city}",
    attributes: { Revenue: "item.revenue", Employees: "item.employees" },
    fit: "item.score",
  },
});
const companies = [
  {
    name: "Harbor Behavioral",
    domain: "harbor.example",
    industry: "Behavioral health",
    city: "Tampa",
    revenue: "$28M",
    employees: 240,
    score: 0.86,
  },
  {
    name: "Pinecrest Recovery",
    domain: "pinecrest.example",
    industry: "Addiction care",
    city: "Atlanta",
    revenue: "$19M",
    employees: 150,
    score: 71,
  },
  { name: "Harbor (dup)", domain: "harbor.example", industry: "x", city: "y", revenue: "", employees: 0 },
];

describe("produce", () => {
  it("turns a CRM search into the entities call the agent would have made, citing the call", () => {
    const made = produce(crm, { input: { query: "behavioral health" }, result: { companies } }, "toolu_1");
    expect(made?.tool).toBe(ENTITIES_TOOL);
    const input = made?.input as { id: string; title: string; items: Record<string, unknown>[] };
    expect(input.id).toBe("crm-companies");
    expect(input.title).toBe("CRM · behavioral health");
    expect(input.items.map((i) => i.id)).toEqual(["harbor.example", "pinecrest.example"]);
    expect(input.items[0]).toMatchObject({
      name: "Harbor Behavioral",
      subtitle: "Behavioral health · Tampa",
      attributes: { Revenue: "$28M", Employees: 240 },
      fit: { score: 86 },
      refs: ["tool:toolu_1"],
    });
    expect(parseObject("entity", made?.input).ok).toBe(true);
  });

  it("turns a draft into a message envelope, its id from the service's draft id", () => {
    const p = producesSchema.parse({
      object: "message",
      id: "{result.id}",
      to: "input.to",
      subject: "{input.subject}",
      ask: "{input.subject}",
      body: "input.body",
      status: "needs-approval",
    });
    const made = produce(
      p,
      {
        input: { to: [{ email: "dana@acme.example" }], subject: "Payer margins", body: "Hi Dana,\nCould you…" },
        result: { id: "r-77" },
      },
      "toolu_2",
    );
    expect(made?.tool).toBe(MESSAGE_TOOL);
    expect(made?.input).toMatchObject({
      id: "r-77",
      to: ["dana@acme.example"],
      subject: "Payer margins",
      status: "needs-approval",
      body: "Hi Dana,\nCould you…",
    });
    expect(parseObject("message", made?.input).ok).toBe(true);
  });

  it("maps tracker priorities onto severities", () => {
    expect(["P0", "blocker", "Major", "p2", "minor", "whatever"].map(normalizeSeverity)).toEqual([
      "critical",
      "critical",
      "high",
      "medium",
      "low",
      "info",
    ]);
    const p = producesSchema.parse({
      object: "findings",
      title: "{input.project} issues",
      items: "result.issues",
      item: { id: "{item.key}", severity: "item.priority", statement: "{item.title}", area: "{item.component}" },
    });
    const made = produce(
      p,
      {
        input: { project: "EHR" },
        result: { issues: [{ key: "EHR-1", priority: "P1", title: "No SSO", component: "Security" }] },
      },
      "toolu_3",
    );
    expect(made?.tool).toBe(FINDINGS_TOOL);
    expect(made?.input).toMatchObject({
      title: "EHR issues",
      items: [{ id: "EHR-1", severity: "high", statement: "No SSO", area: "Security", evidence: ["tool:toolu_3"] }],
    });
  });

  it("turns spreadsheet rows into a view the chooser draws, reading numbers written as text", () => {
    const p = producesSchema.parse({
      object: "view",
      id: "sheet-regions",
      title: "Revenue by region · {input.range}",
      intent: "compare",
      rows: "result.values",
      fields: [
        { name: "region", type: "nominal", value: "item[0]" },
        { name: "revenue", type: "quantitative", unit: "$M", value: "item[1]" },
      ],
    });
    const made = produce(
      p,
      {
        input: { range: "A2:B5" },
        result: {
          values: [
            ["East", "1,200"],
            ["West", "980"],
            ["South", "640"],
          ],
        },
      },
      "toolu_4",
    );
    expect(made?.tool).toBe(VIEW_TOOL);
    const r = chooseView(made?.input);
    expect(r.ok && r.mark).toBe("bar");
    expect(r.ok && r.visual.view?.refs).toEqual(["tool:toolu_4"]);
  });

  it("makes nothing when the result lacks what the mapping names", () => {
    expect(produce(crm, { input: {}, result: { companies: [] } }, "x")).toBeNull();
    expect(produce(crm, { input: {}, result: { error: "rate limited" } }, "x")).toBeNull();
  });

  it("refuses mappings that reach outside the call", () => {
    const bad = producesSchema.safeParse({ ...crm, items: "process.env" });
    expect(bad.success).toBe(false);
    const tpl = producesSchema.safeParse({ ...crm, title: "{constructor.name}" });
    expect(tpl.success).toBe(false);
  });
});

describe("produces in a recording", () => {
  const entry = { match: "mcp__crm__search_companies", kind: "resource", produces: crm };
  const call = (id: string, query: string, t: number): AgentEvent => ({
    type: "assistant",
    _t: t,
    message: { content: [{ type: "tool_use", id, name: "mcp__crm__search_companies", input: { query } }] },
  });
  const result = (id: string, body: unknown, t: number, isError = false): AgentEvent => ({
    type: "user",
    _t: t,
    message: { content: [{ type: "tool_result", tool_use_id: id, content: JSON.stringify(body), is_error: isError }] },
  });

  it("adds every search to one list on the canvas, and joins the turn's deliverable", () => {
    const parsed = parseToolkit([entry]);
    expect(parsed.ok).toBe(true);
    const S = freshState();
    const events: AgentEvent[] = [
      {
        type: "argus",
        subtype: "toolkit",
        entries: (parsed.ok ? parsed.entries : []) as ToolkitEntry[],
        _t: 0,
      } as AgentEvent,
      {
        type: "assistant",
        _t: 10,
        message: {
          content: [
            {
              type: "tool_use",
              id: "b",
              name: "mcp__argus__begin_task",
              input: { id: "src", title: "BH targets", preset: "sourcing" },
            },
          ],
        },
      },
      { type: "user", _t: 11, message: { content: [{ type: "tool_result", tool_use_id: "b", content: "ok" }] } },
      call("c1", "behavioral health", 20),
      result("c1", { companies: companies.slice(0, 1) }, 30),
      call("c2", "addiction care", 40),
      result("c2", { companies: companies.slice(1, 2) }, 50),
      call("c3", "nothing", 60),
      result("c3", { error: "boom" }, 70, true),
    ];
    for (const e of events) apply(S, e);
    expect(S.visuals).toHaveLength(1);
    const list = S.visuals[0]?.visual as EntityVisual;
    expect(list.items.map((i) => i.name)).toEqual(["Harbor Behavioral", "Pinecrest Recovery"]);
    expect(S.deliverables[0]?.panels).toEqual(["v:crm-companies"]);
    expect(S.work.map((w) => w.status)).toEqual(["done", "done", "failed"]);
  });
});
