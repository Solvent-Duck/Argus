import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  allPresets,
  apply,
  buildBoard,
  buildScene,
  chooseView,
  DEFAULT_PROFILE,
  findPreset,
  freshState,
  mergePresets,
  outlineOf,
  PRESET_IDS,
  PRESETS,
  parsePresets,
  parseTaskOp,
  presetGuide,
  presetSchema,
} from "../src/index.ts";

describe("presets", () => {
  it("cover the six kinds of task, each valid and with one lead", () => {
    expect(PRESET_IDS).toEqual(["research", "financials", "diligence", "sourcing", "memo", "email"]);
    for (const p of PRESETS) {
      expect(presetSchema.safeParse(p).success).toBe(true);
      expect(p.panels.filter((x) => x.lead)).toHaveLength(1);
      for (const x of p.panels) {
        if (x.tool === "present_view") expect(x.example && x.mark).toBeTruthy();
        else expect(x.fill).toBeTruthy();
      }
    }
  });

  it("only suggest views the chooser draws as the mark they name", () => {
    for (const p of PRESETS)
      for (const x of p.panels.filter((y) => y.tool === "present_view")) {
        const r = chooseView({ id: "x", title: x.name, ...x.example });
        if (!r.ok) throw new Error(`${p.id}/${x.name}: ${r.error}`);
        expect(`${p.id}/${x.name}: ${r.mark}`).toBe(`${p.id}/${x.name}: ${x.mark}`);
      }
  });

  it("guide the agent with each panel, its fields and its mark", () => {
    const guide = presetGuide(PRESETS.find((p) => p.id === "diligence") as (typeof PRESETS)[number]);
    expect(guide).toMatch(/^Preset: Diligence\./);
    expect(guide).toMatch(/Give a verdict/);
    expect(guide).toMatch(
      /- Status matrix \(lead\): present_view, intent status, fields like workstream \(nominal\), dimension \(nominal\), rating \(ordinal: red, amber, green\); draws as heatmap\./,
    );
    expect(guide).toMatch(/- Findings: present_findings: one item per issue/);
    expect(guide.length).toBeLessThan(1800);
  });
});

const call = (id: string, input: Record<string, unknown>, t: number): AgentEvent => ({
  type: "assistant",
  _t: t,
  message: { content: [{ type: "tool_use", id, name: "mcp__argus__begin_task", input }] },
});
const ok = (id: string, t: number): AgentEvent => ({
  type: "user",
  _t: t,
  message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] },
});

describe("begin_task with a preset", () => {
  it("takes the preset's outline when it gives none, and remembers the preset", () => {
    const S = freshState();
    for (const e of [call("b", { id: "dd", title: "Acme diligence", preset: "diligence" }, 0), ok("b", 1)]) apply(S, e);
    const d = S.deliverables[0];
    expect(d?.preset).toBe("diligence");
    expect(d?.steps.map((s) => s.label)).toEqual([
      "Financial",
      "Commercial",
      "Regulatory",
      "Legal",
      "Team",
      "Data-room requests",
    ]);
    const node = buildScene(S, 10).nodes.find((n) => n.id === "d:dd");
    expect(node?.type === "deliverable" && node.kind).toBe("Diligence");
    const [w] = buildBoard([{ profile: DEFAULT_PROFILE, state: S }], 10, {});
    expect(w?.deliverable?.kind).toBe("Diligence");
  });

  it("keeps its own outline over the preset's", () => {
    const r = parseTaskOp("mcp__argus__begin_task", { id: "x", title: "T", preset: "email", outline: ["Draft"] });
    expect(r.ok && r.op.op === "begin" && outlineOf(r.op.data)).toEqual(["Draft"]);
  });

  it("leaves which presets exist to the server, and refuses a task with neither outline nor preset", () => {
    // a team's preset ids are only known where its presets file is read, so the schema checks the shape alone
    expect(parseTaskOp("mcp__argus__begin_task", { id: "x", title: "T", preset: "ic-memo" }).ok).toBe(true);
    expect(parseTaskOp("mcp__argus__begin_task", { id: "x", title: "T", preset: "not an id!" }).ok).toBe(false);
    const none = parseTaskOp("mcp__argus__begin_task", { id: "x", title: "T" });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.error).toMatch(/outline: give an outline, or a preset/);
  });
});

describe("team presets", () => {
  const icMemo = presetSchema.parse({
    id: "ic-memo",
    title: "IC memo",
    use: "The memo for our investment committee.",
    outline: ["Thesis", "Market", "Returns", "Risks", "Ask"],
    bottomLine: "The ask and the expected return, e.g. 'Invest $40M for 3.1x'.",
    verdict: true,
    panels: [
      {
        name: "Returns",
        lead: true,
        tool: "present_view",
        why: "Base, upside and downside cases.",
        mark: "bar",
        example: {
          intent: "compare",
          fields: [
            { name: "case", type: "nominal" },
            { name: "moic", type: "quantitative", unit: "x" },
          ],
          rows: [
            { case: "Downside", moic: 1.4 },
            { case: "Base", moic: 3.1 },
            { case: "Upside", moic: 4.5 },
          ],
        },
      },
      { name: "Risks", tool: "present_findings", why: "What breaks the case.", fill: "severity, area, statement" },
    ],
    tips: [],
  });

  it("validate like the built-ins, including that each example draws as its mark", () => {
    expect(parsePresets([icMemo]).ok).toBe(true);
    const wrong = { ...icMemo, panels: [{ ...icMemo.panels[0], mark: "line" }, icMemo.panels[1]] };
    const r = parsePresets([wrong]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("0.panels.0.example: draws as bar, not line; fix the example or the mark");
    const twoLeads = { ...icMemo, panels: icMemo.panels.map((x) => ({ ...x, lead: true })) };
    const t = parsePresets([twoLeads]);
    expect(!t.ok && t.error).toMatch(/exactly one panel as lead \(found 2\)/);
  });

  it("override a built-in by id and add their own", () => {
    const ours = { ...icMemo, id: "diligence", title: "Our diligence" };
    const all = allPresets([ours, icMemo]);
    expect(all.map((p) => p.id)).toEqual([
      "research",
      "financials",
      "diligence",
      "sourcing",
      "memo",
      "email",
      "ic-memo",
    ]);
    expect(findPreset("diligence", [ours])?.title).toBe("Our diligence");
    expect(mergePresets([icMemo], [{ ...icMemo, title: "IC memo v2" }])[0]?.title).toBe("IC memo v2");
  });

  it("reach the canvas and the Board through argus/presets, so recordings replay with them", () => {
    const S = freshState();
    const events: AgentEvent[] = [
      { type: "argus", subtype: "presets", presets: [icMemo], _t: 0 } as AgentEvent,
      call("b", { id: "memo", title: "Acme IC memo", preset: "ic-memo" }, 1),
      ok("b", 2),
    ];
    for (const e of events) apply(S, e);
    expect(S.deliverables[0]?.steps.map((s) => s.label)).toEqual(icMemo.outline);
    const [w] = buildBoard([{ profile: DEFAULT_PROFILE, state: S }], 10, {});
    expect(w?.deliverable?.kind).toBe("IC memo");
  });
});
