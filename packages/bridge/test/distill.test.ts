import { type AgentEvent, apply, buildBoard, buildScene, DEFAULT_PROFILE, freshState } from "@argus/core";
import { describe, expect, it } from "vitest";
import { type DistillAsk, Distiller } from "../src/distill.ts";

const ANSWER =
  "Hold for now. Acme's revenue grew about 70% in two years to $31M a quarter, but its Medicaid share nearly doubled to 34%, which squeezes margin. Ask for payer-level contribution margins and wait for the final 2027 fee schedule before taking this to IC.";
const SRC = "https://acmehealth.example/dataroom/q2-2026";

const turn = (text: string, t = 0): AgentEvent =>
  ({ type: "argus", subtype: "turn", turn: 1, text, _t: t }) as AgentEvent;
const use = (id: string, name: string, input: Record<string, unknown>, t = 1): AgentEvent => ({
  type: "assistant",
  _t: t,
  message: { content: [{ type: "tool_use", id, name, input }] },
});
const res = (id: string, text: string, t = 2): AgentEvent => ({
  type: "user",
  _t: t,
  message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] },
});
const done = (result: string, t = 3): AgentEvent => ({
  type: "result",
  subtype: "success",
  is_error: false,
  result,
  _t: t,
});

const model = {
  worth: true,
  title: "Acme Health diligence",
  preset: "diligence",
  bottom_line: { line: "Hold: growth is real, but a Medicaid shift squeezes margin", verdict: "hold" },
  steps: ["Read the Q2 results", "Check payer mix", "Conclude"],
  views: [
    {
      title: "Revenue up 70% in two years",
      intent: "trend",
      fields: [
        { name: "year", type: "temporal" },
        { name: "revenue", type: "quantitative", unit: "$M" },
      ],
      rows: [
        { year: 2024, revenue: 18, ref: SRC },
        { year: 2025, revenue: 24, ref: SRC },
        { year: 2026, revenue: 31, ref: SRC },
      ],
    },
    { title: "Broken", intent: "trend", fields: [], rows: [] },
  ],
  findings: [{ severity: "critical", statement: "Medicaid share rose from 18% to 34%", area: "Commercial" }],
};

function run(events: AgentEvent[], answer: unknown = model) {
  const emitted: AgentEvent[] = [];
  const prompts: string[] = [];
  const ask: DistillAsk = async (_system, prompt) => {
    prompts.push(prompt);
    return answer;
  };
  const d = new Distiller({ model: "test", emit: (ev) => emitted.push(ev), ask });
  for (const ev of events) d.observe(ev);
  return { d, emitted, prompts };
}

describe("distiller", () => {
  const research = [
    turn("Diligence on Acme Health: go or no-go?"),
    use("f1", "WebFetch", { url: SRC, prompt: "revenue" }),
    res("f1", "Acme Health Q2 2026 results\nRevenue $31M"),
    use("c1", "mcp__argus__cite_figure", { label: "Q2 revenue", value: "$31M", ref: SRC }),
    res("c1", "Cited."),
    done(ANSWER),
  ];

  it("builds a deliverable from a turn that ended without one, from the answer, its sources and figures", async () => {
    const { d, emitted, prompts } = run(research);
    await d.idle();
    expect(prompts[0]).toContain(ANSWER);
    expect(prompts[0]).toContain(`- ${SRC} (Acme Health Q2 2026 results)`);
    expect(prompts[0]).toContain("- Q2 revenue: $31M");
    expect(emitted).toHaveLength(1);
    const ev = emitted[0] as AgentEvent & { id: string; data: { views: unknown[] } };
    expect(ev).toMatchObject({ type: "argus", subtype: "deliverable", id: "distilled-1", origin: "distilled" });
    expect(ev.data.views).toHaveLength(1); // the broken view is dropped before it is recorded
  });

  it("puts a labelled deliverable on the canvas and the Board when the event is replayed", async () => {
    const { d, emitted } = run(research);
    await d.idle();
    const S = freshState();
    for (const ev of [...research, ...emitted]) apply(S, ev);
    const del = S.deliverables[0];
    expect(del?.origin).toBe("distilled");
    expect(del?.bottom?.verdict).toBe("hold");
    expect(del?.steps.every((s) => s.status === "done")).toBe(true);
    expect(S.visuals.map((v) => v.visual.kind)).toEqual(["bar", "finding"]); // three points over time read best as bars
    const node = buildScene(S, 10).nodes.find((n) => n.type === "deliverable");
    expect(node?.type === "deliverable" && node.distilled).toBe(true);
    const [w] = buildBoard([{ profile: DEFAULT_PROFILE, state: S }], 10, {});
    expect(w?.deliverable?.distilled).toBe(true);
    expect(w?.deliverable?.kind).toBe("Diligence");
  });

  it("drops a verdict the answer does not state", async () => {
    const answer = ANSWER.replace("Hold for now. ", "").replace(" and wait for", ", then check");
    const { d, emitted } = run([...research.slice(0, -1), done(answer)]);
    await d.idle();
    const data = (emitted[0] as AgentEvent & { data: { bottom_line: Record<string, unknown> } }).data;
    expect(data.bottom_line).toEqual({ line: "Hold: growth is real, but a Medicaid shift squeezes margin" });
  });

  it("leaves alone turns with their own deliverable, short replies, failures, consult answers and unworthy answers", async () => {
    const cases: AgentEvent[][] = [
      [
        turn("x"),
        use("b", "mcp__argus__begin_task", { id: "t", title: "T", outline: ["A"] }),
        res("b", "ok"),
        done(ANSWER),
      ],
      [turn("x"), done("Sure, done.")],
      [turn("x"), { ...done(ANSWER), is_error: true }],
      [turn("x"), ...[done(ANSWER)].map((e) => ({ ...e, thread: "consult-1" }))],
    ];
    for (const events of cases) {
      const { d, emitted, prompts } = run(events);
      await d.idle();
      expect(emitted).toHaveLength(0);
      expect(prompts.length).toBeLessThanOrEqual(0);
    }
    const unworthy = run([turn("x"), done(ANSWER)], { ...model, worth: false });
    await unworthy.d.idle();
    expect(unworthy.emitted).toHaveLength(0);
  });

  it("survives a model that fails or returns the wrong shape", async () => {
    const logs: string[] = [];
    const bad = new Distiller({
      model: "test",
      emit: () => {
        throw new Error("should not emit");
      },
      ask: async () => ({ nope: true }),
      log: (m) => logs.push(m),
    });
    for (const ev of [turn("x"), done(ANSWER)]) bad.observe(ev);
    await bad.idle();
    expect(logs[0]).toMatch(/did not match the schema/);
  });
});

describe("distilled units", () => {
  it("shortens spelled-out units so the view survives validation", async () => {
    const spelled = {
      ...model,
      views: [
        {
          ...model.views[0],
          fields: [
            { name: "year", type: "temporal" },
            { name: "revenue", type: "quantitative", unit: "USD millions" },
          ],
        },
      ],
    };
    const { d, emitted } = run([turn("x"), done(ANSWER)], spelled);
    await d.idle();
    const S = freshState();
    for (const ev of [turn("x"), done(ANSWER), ...emitted]) apply(S, ev);
    const bar = S.visuals.find((v) => v.visual.kind === "bar")?.visual;
    expect(bar && "unit" in bar && bar.unit).toBe("$M");
  });
});
