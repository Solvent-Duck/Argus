import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  type AgentProfile,
  apply,
  buildScene,
  buildTeamScene,
  COMMONS,
  CONSULT_TOOL,
  DEFAULT_PROFILE,
  freshState,
  TERRITORY,
  type TeamAgent,
  teamId,
  translatePath,
} from "../src/index.ts";
import { questionSession, sampleRun } from "./fixture.ts";

const profile = (id: string): AgentProfile => ({ ...DEFAULT_PROFILE, id, name: id.toUpperCase() });
const agent = (id: string, events: AgentEvent[], count = events.length): TeamAgent => {
  const state = freshState();
  for (const ev of events.slice(0, count)) apply(state, ev);
  return { profile: profile(id), state };
};
const END = Number.POSITIVE_INFINITY;
const inside = (n: { x: number; y: number; w: number; h: number }, t: { x: number; y: number; w: number; h: number }) =>
  n.x >= t.x && n.y >= t.y && n.x + n.w <= t.x + t.w && n.y + n.h <= t.y + t.h;

describe("team scene", () => {
  const sample = sampleRun();
  const question = questionSession();

  it("lays agents out side by side, each in its own territory", () => {
    const sc = buildTeamScene([agent("a", sample), agent("b", question)], END);
    const [ta, tb] = sc.territories;
    expect(sc.territories.map((t) => t.agent)).toEqual(["a", "b"]);
    expect(ta?.x).toBe(0);
    expect(tb?.x).toBe((ta?.x ?? 0) + (ta?.w ?? 0) + TERRITORY.gap);
    for (const n of sc.nodes) {
      if (n.type === "commons" || n.type === "territory" || n.type === "thought") continue;
      const t = sc.territories.find((x) => x.agent === n.agent);
      expect(t, n.id).toBeDefined();
      expect(inside(n, t as NonNullable<typeof t>), n.id).toBe(true);
    }
  });

  it("keeps each agent's own scene, with ids prefixed by the agent", () => {
    const a = agent("a", question);
    const own = buildScene(a.state, END, { actor: "a" });
    const sc = buildTeamScene([a], END);
    const mine = sc.nodes.filter((n) => n.agent === "a" && n.type !== "territory");
    expect(mine.map((n) => n.ref)).toEqual(own.nodes.map((n) => n.id));
    expect(mine.every((n) => n.id === teamId("a", n.ref ?? ""))).toBe(true);
    expect(sc.edges.map((e) => e.id)).toEqual(own.edges.map((e) => teamId("a", e.id)));
    const t = sc.territories[0];
    const dx = (mine[0]?.x ?? 0) - (own.nodes[0]?.x ?? 0);
    expect(sc.cursors[0]?.x).toBe((own.cursors[0]?.x ?? 0) + dx);
    expect(sc.cursors[0]?.actor).toBe("a");
    expect(t?.y).toBe(0);
  });

  it("pulls sources several agents read into the commons, linked to each copy", () => {
    const sc = buildTeamScene([agent("a", sample), agent("b", sample), agent("c", question)], END);
    const commons = sc.nodes.filter((n) => n.type === "commons");
    const sampleSources = new Set(
      buildScene(agent("x", sample).state, END, { frames: new Map([["sources:1", true]]) })
        .nodes.filter((n) => n.type === "source")
        .map((n) => (n.type === "source" ? n.url : "")),
    );
    expect(commons.length).toBeGreaterThan(0);
    expect(commons.length).toBe(sampleSources.size);
    for (const c of commons) {
      if (c.type !== "commons") continue;
      expect(c.owners).toEqual(["a", "b"]);
      expect(c.y + c.h).toBeLessThanOrEqual((sc.territories[0]?.y ?? 0) - COMMONS.below + COMMONS.gap);
    }
    const shared = sc.edges.filter((e) => e.kind === "shared");
    expect(shared.length).toBe(commons.length * 2);
    expect(new Set(shared.map((e) => e.agent))).toEqual(new Set(["a", "b"]));
  });

  it("has no commons when nothing is shared", () => {
    const sc = buildTeamScene([agent("a", sample), agent("b", question)], END);
    expect(sc.nodes.some((n) => n.type === "commons")).toBe(false);
    expect(sc.territories.every((t) => t.y === 0)).toBe(true);
  });

  it("leaves hidden agents off the canvas", () => {
    const sc = buildTeamScene([agent("a", sample), agent("b", sample)], END, { hidden: new Set(["a"]) });
    expect(sc.territories.map((t) => t.agent)).toEqual(["b"]);
    expect(sc.cursors.map((c) => c.actor)).toEqual(["b"]);
    expect(sc.nodes.some((n) => n.type === "commons")).toBe(false);
  });

  it("gives every agent a cursor and focuses on the agents still working", () => {
    const asked = question.findIndex((e) => e.type === "argus" && e.subtype === "control_request") + 1;
    const waiting = agent("b", question, asked);
    const sc = buildTeamScene([agent("a", sample), waiting], waiting.state.lastT);
    expect(sc.cursors.map((c) => [c.actor, c.status])).toEqual([
      ["a", "done"],
      ["b", "waiting"],
    ]);
    const tb = sc.territories[1];
    expect(sc.focus).toEqual(tb?.focus);
    const header = sc.byId.get(teamId("b", "territory"));
    expect(header?.type === "territory" && header.verb).toBe("Waiting for you");
  });

  it("is deterministic", () => {
    const build = () => buildTeamScene([agent("a", sample), agent("b", sample)], END);
    const strip = (s: ReturnType<typeof build>) => ({ nodes: s.nodes, edges: s.edges, territories: s.territories });
    expect(strip(build())).toEqual(strip(build()));
  });
});

describe("consults on the team canvas", () => {
  const asker: AgentEvent[] = [
    { type: "argus", subtype: "turn", turn: 1, text: "Ask B", _t: 0 },
    {
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", id: "tu_k1", name: CONSULT_TOOL, input: { agent: "B", question: "What is it?" } },
        ],
      },
      _t: 10,
    },
  ];
  const asked: AgentEvent[] = [
    { type: "argus", subtype: "turn", turn: 1, text: "A asks you: What is it?", thread: "a.k1", _t: 12 },
    { type: "assistant", message: { content: [{ type: "text", text: "42." }] }, thread: "a.k1", _t: 20 },
    { type: "result", subtype: "success", is_error: false, result: "42.", thread: "a.k1", _t: 21 },
  ];

  it("tags what an agent says while answering, and remembers the turn", () => {
    const b = agent("b", asked);
    expect(b.state.threads.get("a.k1")).toBe(1);
    expect(b.state.chat.length).toBeGreaterThan(0);
    expect(b.state.chat.every((m) => m.thread === "a.k1")).toBe(true);
  });

  it("draws an edge from the asker's card to where the teammate answered", () => {
    const consults = [{ id: "a.k1", from: "a", to: "b", toolUseId: "tu_k1", status: "replied" as const }];
    const sc = buildTeamScene([agent("a", asker), agent("b", asked)], END, { consults });
    const edge = sc.edges.find((e) => e.kind === "consult");
    expect(edge).toMatchObject({ id: "e:consult:a.k1", agent: "a" });
    const card = sc.byId.get(teamId("a", "w:tu_k1"));
    expect(edge?.d.startsWith(`M${(card?.x ?? 0) + (card?.w ?? 0)},`)).toBe(true);
    // no edge when either side is hidden
    expect(
      buildTeamScene([agent("a", asker), agent("b", asked)], END, { consults, hidden: new Set(["b"]) }).edges.some(
        (e) => e.kind === "consult",
      ),
    ).toBe(false);
  });
});

describe("translatePath", () => {
  it("moves every coordinate pair", () => {
    expect(translatePath("M10,20 C30.5,20 -4,8 50,60", 5, -10)).toBe("M15,10 C35.5,10 1,-2 55,50");
  });
});
