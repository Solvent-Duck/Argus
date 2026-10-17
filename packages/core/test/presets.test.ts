import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  buildBoard,
  buildScene,
  chooseView,
  DEFAULT_PROFILE,
  freshState,
  outlineOf,
  PRESET_IDS,
  PRESETS,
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

describe("begin_task with a preset", () => {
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

  it("refuses an unknown preset, and a task with neither outline nor preset", () => {
    const bad = parseTaskOp("mcp__argus__begin_task", { id: "x", title: "T", preset: "poetry" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/preset: must be one of research, financials/);
    const none = parseTaskOp("mcp__argus__begin_task", { id: "x", title: "T" });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.error).toMatch(/outline: give an outline, or a preset/);
  });
});
