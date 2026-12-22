import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  answerHeight,
  apply,
  buildScene,
  type EdgeKind,
  FOLD,
  freshState,
  NOW_H,
  nextOf,
  type Scene,
  type SceneNode,
  type SceneOptions,
  syntheticSession,
  triggerOf,
} from "../src/index.ts";
import { sampleRun } from "./fixture.ts";

let clock = 0;
const turn = (n: number, text: string): AgentEvent =>
  ({ type: "argus", subtype: "turn", turn: n, text, _t: ++clock }) as AgentEvent;
const use = (id: string, name: string, input: Record<string, unknown>): AgentEvent =>
  ({
    type: "assistant",
    message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
    _t: ++clock,
  }) as AgentEvent;
const done = (id: string, content = "ok", structured?: unknown): AgentEvent =>
  ({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
    ...(structured ? { tool_use_result: structured } : {}),
    _t: ++clock,
  }) as AgentEvent;
const call = (id: string, name: string, input: Record<string, unknown>, out?: string, structured?: unknown) => [
  use(id, name, input),
  done(id, out, structured),
];
const end = (result: string): AgentEvent => ({ type: "result", subtype: "success", result, _t: ++clock }) as AgentEvent;
const build = (events: AgentEvent[], opts?: SceneOptions): Scene => {
  const S = freshState();
  for (const e of events) apply(S, e);
  return buildScene(S, Number.POSITIVE_INFINITY, opts);
};
const links = (s: Scene, kind: EdgeKind) => s.edges.filter((e) => e.kind === kind).map((e) => `${e.from} > ${e.to}`);
const node = <T extends SceneNode["type"]>(s: Scene, type: T) =>
  s.nodes.filter((n): n is Extract<SceneNode, { type: T }> => n.type === type);

describe("what set a turn off", () => {
  it("tells a person from what else can start one", () => {
    const kind = (raw: string) => triggerOf(raw).kind;
    expect(triggerOf("Fix the cart")).toEqual({ kind: "you", label: "You", text: "Fix the cart" });
    // their own words count, whatever came with them
    expect(triggerOf("<system-reminder>The pull request merged.</system-reminder>\nwhats next")).toMatchObject({
      kind: "you",
      text: "whats next",
    });
    expect(kind("<ci-monitor-event>checks failed</ci-monitor-event>")).toBe("ci");
    expect(kind("<github-webhook-activity>pushed</github-webhook-activity>")).toBe("webhook");
    expect(kind("<scheduled-task>nightly</scheduled-task>")).toBe("schedule");
    expect(kind("<side-sessions-event>It finished.</side-sessions-event>")).toBe("session");
    expect(kind("<system-reminder>Something changed.</system-reminder>")).toBe("event");
    expect(kind("Background (from the session that started this one):\nA.\n\nTask:\nDo it.")).toBe("session");
    expect(triggerOf("Do it", { startedBy: "Plan the release" })).toMatchObject({
      kind: "session",
      label: "Plan the release",
    });
  });

  it("says what an event is about, not the ids around it", () => {
    const raw =
      "<task-notification>\n<task-id>bk0</task-id>\n<summary>Background command &quot;npm test 2&gt;&amp;1&quot; completed</summary>\n</task-notification>";
    expect(triggerOf(raw)).toEqual({
      kind: "background",
      label: "Background task",
      text: 'Background command "npm test 2>&1" completed',
    });
  });
});

describe("what a turn set off", () => {
  const shell = (command: string, out = "", background = false) =>
    nextOf({ tool: "Bash", status: "done", out, label: "x", extra: { type: "command", command, background } }).map(
      (n) => `${n.kind}: ${n.label}`,
    );
  it("finds it in commands, where a program is run and not where it is written about", () => {
    expect(shell("npm test && git push -q origin main")).toEqual(["push: Pushed to the remote"]);
    expect(shell("gh pr create --title x")).toEqual(["pr: Opened a pull request"]);
    expect(shell("sleep 1; gh pr merge 7 --merge")).toEqual(["pr: Merged pull request 7"]);
    expect(shell("curl -X POST https://hooks.example.com/x -d '{}'")).toEqual(["webhook: Called hooks.example.com"]);
    expect(shell("curl -X POST http://localhost:3000/x")).toEqual([]);
    expect(shell("curl https://example.com/docs")).toEqual([]);
    expect(shell("echo 'then git push it'")).toEqual([]);
    expect(shell("cat > notes.md <<'EOF'\ngit push origin main\nEOF\nls")).toEqual([]);
    expect(shell("npm run dev", "running in background · bk1", true)).toEqual(["background: x"]);
  });

  it("finds sessions, schedules and messages in tool calls, but not in ones that failed", () => {
    const of = (tool: string, input: Record<string, unknown>, status: "done" | "failed" = "done") =>
      nextOf({ tool, status, out: "Started (task_1edb59f0)", label: "" }, input);
    expect(of("mcp__app__start_session", { title: "Check the relay" })).toEqual([
      { kind: "session", label: "Check the relay", detail: "", refs: ["task_1edb59f0"] },
    ]);
    expect(of("ScheduleWakeup", { reason: "Check the deploy" })[0]?.kind).toBe("schedule");
    expect(of("ScheduleWakeup", { stop: true })).toEqual([]);
    expect(of("SendMessage", { to: "worker", summary: "Hand over" })[0]).toMatchObject({
      kind: "message",
      detail: "worker",
    });
    expect(of("mcp__app__start_session", { title: "x" }, "failed")).toEqual([]);
  });
});

describe("a turn as a flow", () => {
  const events = [
    turn(1, "Fix the total"),
    ...call("r1", "Read", { file_path: "/w/src/cart.ts" }),
    ...call("r2", "Read", { file_path: "/w/README.md" }),
    ...call("b1", "Bash", { command: "npm test", description: "Run the tests" }),
    ...call("e1", "Edit", { file_path: "/w/src/cart.ts", old_string: "a", new_string: "b" }, "ok", {
      structuredPatch: [{ lines: ["-a", "+b", "+c"] }],
    }),
    ...call("p1", "Bash", { command: "git push" }),
    ...call("r3", "Read", { file_path: "/w/CHANGELOG.md" }),
    end("The total is right."),
  ];
  const scene = build(events);

  it("runs from the trigger through the actions to the answer", () => {
    expect(links(scene, "start")).toEqual(["turn:1 > w:b1"]);
    expect(links(scene, "flow")).toEqual(["w:b1 > w:e1", "w:e1 > w:p1"]);
    expect(links(scene, "result")).toContain("w:p1 > answer:1");
    expect(scene.byId.get("answer:1")).toMatchObject({ type: "answer", state: "done", text: "The total is right." });
    // left to right
    const x = (id: string) => scene.byId.get(id)?.x ?? Number.NaN;
    expect(x("turn:1")).toBeLessThan(x("w:b1"));
    expect(x("w:b1")).toBeLessThan(x("answer:1"));
  });

  it("links each source to the action it led to, and says when the action names it", () => {
    // both were read on the way to the first command, which names neither
    expect(links(scene, "feed")).toEqual([
      "s:file:/w/src/cart.ts > w:b1",
      "s:file:/w/README.md > w:b1",
      // read after the last action: it fed the answer
      "s:file:/w/CHANGELOG.md > answer:1",
    ]);
    // the edit is of a file it had read
    expect(links(scene, "used")).toEqual(["s:file:/w/src/cart.ts > w:e1"]);
  });

  it("puts sources level with their action", () => {
    const at = (id: string) => scene.byId.get(id) as SceneNode;
    expect(Math.abs(at("s:file:/w/src/cart.ts").y - at("w:b1").y)).toBeLessThan(260);
  });

  it("adds up the files it changed, and shows what it set off beside the action that did", () => {
    expect(node(scene, "changes")[0]?.files).toEqual([
      { file: "/w/src/cart.ts", added: 2, removed: 1, created: false },
    ]);
    const [next] = node(scene, "next");
    expect(next).toMatchObject({ kind: "push", label: "Pushed to the remote", count: 1 });
    expect(links(scene, "spawn")).toEqual([`w:p1 > ${next?.id}`]);
  });

  it("shows an answer still being written beside the action in hand", () => {
    const S = build(events.slice(0, -3));
    const answer = S.byId.get("answer:1") as SceneNode;
    expect(answer).toMatchObject({ type: "answer", state: "writing" });
    expect(answer.y).toBeGreaterThanOrEqual(S.byId.get("w:p1")?.y ?? Number.NaN);
    expect(links(S, "pending")).toEqual(["w:p1 > answer:1"]);
  });
});

describe("from one turn to the next", () => {
  it("leads from the output to the next trigger", () => {
    const s = build([turn(1, "One"), end("Done one."), turn(2, "Two"), end("Done two.")]);
    expect(links(s, "then")).toEqual(["answer:1 > turn:2"]);
  });

  it("leads from what a turn set off to the turn that brought about", () => {
    const s = build([
      turn(1, "Test it"),
      use("b1", "Bash", { command: "npm test", run_in_background: true, description: "Tests" }),
      done("b1", "Command running in background with ID: bk7", { backgroundTaskId: "bk7" }),
      end("I'll wait."),
      turn(2, "<task-notification><task-id>bk7</task-id><summary>Tests completed</summary></task-notification>"),
      end("They pass."),
    ]);
    expect(links(s, "then")).toEqual([]);
    expect(links(s, "spawn")).toEqual(["w:b1 > next:1:0", "next:1:0 > turn:2"]);
  });

  it("shows the sessions around it: the one that started it, and those it started, in their turn", () => {
    const evs = [
      turn(1, "Plan"),
      end("Planned."),
      turn(2, "Go"),
      ...call("b", "Bash", { command: "ls" }),
      end("Going."),
    ];
    const t2 = (evs[2] as { _t: number })._t;
    const s = build(evs, {
      startedBy: { id: "p", title: "Lead" },
      started: [{ id: "c", title: "Worker", t: t2 + 10, status: "running" }],
    });
    expect(s.byId.get("turn:1")).toMatchObject({ trigger: "session", by: "Lead", session: "p" });
    expect(s.byId.get("turn:2")).toMatchObject({ trigger: "you" });
    expect(node(s, "next")).toMatchObject([
      { turn: 2, kind: "session", label: "Worker", session: "c", status: "running" },
    ]);
  });
});

describe("folding", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => [
      ...(i === 9 ? call("r9", "Read", { file_path: "/w/nine.ts" }) : []),
      ...call(`b${i}`, "Bash", { command: `echo ${i}` }),
    ]).flat();
  const long = [turn(1, "Go"), ...many(30), end("Done.")];

  it("folds the middle of a long turn into one card that stands for it", () => {
    const s = build(long);
    expect(node(s, "call")).toHaveLength(FOLD.head + FOLD.tail);
    const [fold] = node(s, "fold");
    expect(fold).toMatchObject({ toggle: "fold:1", label: "23 more actions" });
    expect(fold?.detail).toBe("23 commands · read 1 source");
    expect(s.byId.get("w:b9")).toBe(fold);
    expect(s.byId.get("s:file:/w/nine.ts")).toBe(fold);
    // and all of it fits what following shows
    expect(s.now.y1 - s.now.y0).toBeLessThanOrEqual(NOW_H);
    expect(s.now.y0).toBe(s.bounds.y0);
    // opened, everything is there
    expect(node(build(long, { frames: new Map([["fold:1", true]]) }), "call")).toHaveLength(30);
  });

  it("folds the finished turns of a long session to a row each, and opens one when asked", () => {
    const evs = Array.from({ length: 6 }, (_, i) => [
      turn(i + 1, `Ask ${i + 1}`),
      ...call(`t${i}`, "Bash", { command: "ls" }),
      end(`Answer ${i + 1}`),
    ]).flat();
    const s = build(evs);
    expect(node(s, "turn").map((n) => n.open)).toEqual([false, false, false, false, false, true]);
    expect(node(s, "call").map((n) => n.id)).toEqual(["w:t5"]);
    // the row still says what was asked, that it acted, and what it answered
    expect(node(s, "answer").map((n) => n.text)).toEqual(
      evs.filter((e) => e.type === "result").map((e) => (e as { result: string }).result),
    );
    expect(node(build(evs, { frames: new Map([["turn:2", true]]) }), "call").map((n) => n.id)).toEqual([
      "w:t1",
      "w:t5",
    ]);
  });

  it("keeps the sources the output rests on in sight when it folds the rest", () => {
    const s = build(sampleRun());
    const shown = new Set(node(s, "source").map((n) => n.url));
    for (const f of node(s, "figure")) if (f.urls[0]) expect(shown.has(f.urls[0]), f.label).toBe(true);
  });
});

describe("the layout", () => {
  it("never overlaps two cards, whatever is open", () => {
    const S = freshState();
    for (const e of syntheticSession({ turns: 5, callsPerTurn: 50, seed: 7 })) apply(S, e);
    for (const frames of [
      new Map(),
      new Map([
        ["turn:2", true],
        ["fold:2", true],
        ["turn:4", true],
      ] as const),
    ]) {
      const s = buildScene(S, Number.POSITIVE_INFINITY, { frames });
      const cards = s.nodes.filter((n) => !["dot", "thought", "colhead", "goal"].includes(n.type));
      for (const a of cards)
        for (const b of cards) {
          if (a.id >= b.id) continue;
          const over = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
          const holds = (o: SceneNode, i: SceneNode) =>
            o.type === "call" && !!o.frame && i.y >= o.y && i.y + i.h <= o.y + o.h;
          expect(over && !holds(a, b) && !holds(b, a), `${a.id} / ${b.id}`).toBe(false);
        }
      // every line joins cards that are there
      const ids = new Set(s.nodes.map((n) => n.id));
      for (const e of s.edges) if (e.from) expect(ids.has(e.from) && ids.has(e.to ?? ""), e.id).toBe(true);
    }
  });

  it("makes an answer as tall as its text, up to its room", () => {
    expect(answerHeight("One line.", 300)).toBe(22);
    expect(answerHeight("One.\n\nTwo.", 300)).toBeGreaterThan(44);
    expect(answerHeight("word ".repeat(2000), 300)).toBe(300);
  });

  it("follows the last turn, with the ones before it that fit", () => {
    const evs = Array.from({ length: 12 }, (_, i) => [turn(i + 1, `Ask ${i + 1}`), end(`Answer ${i + 1}`)]).flat();
    const s = build(evs);
    const last = s.bands.at(-1) as { y: number; h: number };
    expect(s.now.y1).toBeGreaterThanOrEqual(last.y + last.h);
    expect(s.now.y1 - s.now.y0).toBeLessThanOrEqual(NOW_H);
    expect(s.bands.filter((b) => b.y >= s.now.y0).length).toBeGreaterThan(2);
    expect(s.now.y0).toBeGreaterThan(s.bounds.y0);
  });

  it("shows a file the user gave first, linked to where it was read", () => {
    const s = build([
      {
        ...turn(1, "Read this"),
        attachments: [
          { id: "aaaa", name: "data.csv", mime: "text/csv", bytes: 4, kind: "text", path: "attachments/data.csv" },
        ],
      } as AgentEvent,
      ...call("r1", "Read", { file_path: "/work/s1/attachments/data.csv" }),
      ...call("b1", "Bash", { command: "wc -l" }),
    ]);
    expect(node(s, "attachment")[0]).toMatchObject({ x: 0, name: "data.csv" });
    expect(s.edges.map((e) => e.id)).toContain("e:att:aaaa:s:file:/work/s1/attachments/data.csv");
  });
});
