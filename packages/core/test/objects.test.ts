import { describe, expect, it } from "vitest";
import {
  type AgentEvent,
  apply,
  buildBoard,
  buildScene,
  cursorVerb,
  DEFAULT_PROFILE,
  degradeVisual,
  draftDiff,
  type EntityVisual,
  entityLayout,
  type FindingVisual,
  findingLayout,
  freshState,
  type MessageVisual,
  mergeObject,
  mergeSummary,
  messageLayout,
  objectKindOfTool,
  parseObject,
  type RunState,
  refsOf,
  sendDiffers,
  sendsMessage,
  severityCounts,
  Timeline,
  visualRows,
  visualSize,
  visualTrace,
  wrapText,
} from "../src/index.ts";
import { loadSession } from "./fixture.ts";

const call = (id: string, name: string, input: Record<string, unknown>, t: number): AgentEvent => ({
  type: "assistant",
  _t: t,
  message: { content: [{ type: "tool_use", id, name: `mcp__argus__${name}`, input }] },
});
const result = (id: string, t: number, isError = false): AgentEvent => ({
  type: "user",
  _t: t,
  message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok", is_error: isError }] },
});
const run = (events: AgentEvent[]): RunState => {
  const S = freshState();
  for (const ev of events) apply(S, ev);
  return S;
};
const messageIn = (S: RunState) => S.visuals.find((v) => v.id === "v:intro-dana")?.visual as MessageVisual;
const entity = (S: RunState, id: string) => S.visuals.find((v) => v.id === `v:${id}`)?.visual as EntityVisual;

const URL1 = "https://list.example/2026";
const acme = { id: "acme", name: "Acme", fit: { score: 60 }, refs: [URL1] };
const beta = { id: "beta", name: "Beta", fit: { score: 85, why: "Right size" }, refs: [URL1] };

describe("object schemas", () => {
  it("maps tool names to objects", () => {
    expect(objectKindOfTool("mcp__argus__present_entities")).toBe("entity");
    expect(objectKindOfTool("mcp__argus__present_findings")).toBe("finding");
    expect(objectKindOfTool("mcp__argus__present_message")).toBe("message");
    expect(objectKindOfTool("mcp__argus__present_view")).toBeNull();
  });

  it("takes an attribute up to 80 characters, such as a person's background line", () => {
    const prior = "Prior: SVP Engineering at Stripe; Director, Payments Infrastructure at Google";
    expect(prior.length).toBeGreaterThan(40);
    const r = parseObject("entity", {
      id: "people",
      title: "Leaders",
      items: [{ id: "cto", name: "Dana Lee", kind: "person", attributes: { Background: prior } }],
    });
    expect(r.ok).toBe(true);
    const long = parseObject("entity", {
      id: "people",
      title: "Leaders",
      items: [{ id: "cto", name: "Dana Lee", attributes: { Background: "x".repeat(81) } }],
    });
    expect(!long.ok && long.error).toMatch(/^items\.0\.attributes\.Background: /);
  });

  it("writes errors for the agent as path: message", () => {
    const r = parseObject("entity", {
      id: "t",
      title: "Targets",
      items: [
        { id: "a", name: "A", attributes: { a: 1, b: 2, c: 3, d: 4, e: 5 } },
        { id: "a", name: "A again", refs: ["not a url"] },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("items.1.refs.0: ref must be an http(s) URL");
    expect(r.error).toContain("items.0.attributes: at most 4 attributes");
    expect(r.error).toContain('items.1.id: "a" is used twice');

    const m = parseObject("message", { id: "m", to: ["x@y.example"], ask: "Reply", body: "Hi" });
    expect(m.ok).toBe(false);
    if (!m.ok) expect(m.error).toBe("subject: an email needs a subject");

    const f = parseObject("finding", {
      id: "f",
      title: "Flags",
      items: [{ id: "x", severity: "bad", statement: "s" }],
    });
    expect(!f.ok && f.error.startsWith("items.0.severity:")).toBe(true);

    const empty = parseObject("finding", { id: "f", title: "Flags", items: [] });
    expect(!empty.ok && empty.error).toBe("items: give at least one finding, or ids to remove");
  });

  it("fills defaults: company kind, open findings, an email draft titled by its subject", () => {
    const e = parseObject("entity", { id: "t", title: "T", items: [{ id: "a", name: "A" }] }, 7);
    expect(e.ok && e.visual.kind === "entity" && e.visual.items[0]).toMatchObject({ kind: "company", t: 7 });
    const m = parseObject("message", { id: "m", to: ["x@y.example"], subject: "Hello", ask: "Reply", body: "Hi" });
    expect(m.ok && m.visual).toMatchObject({
      kind: "message",
      title: "Hello",
      channel: "email",
      status: "draft",
      cc: [],
    });
    const slack = parseObject("message", { id: "s", channel: "slack", to: ["#deals"], ask: "Thoughts?", body: "Hi" });
    expect(slack.ok && slack.visual.title).toBe("To #deals");
  });
});

describe("keyed merges", () => {
  const first = parseObject("entity", { id: "t", title: "Targets", items: [acme, beta] }, 1);
  const prev = (first.ok ? first.visual : undefined) as EntityVisual;

  it("revises known ids in place, appends new ones and drops removed ones", () => {
    const next = parseObject(
      "entity",
      {
        id: "t",
        title: "Targets",
        items: [
          { ...acme, fit: { score: 90 } },
          { id: "gamma", name: "Gamma" },
        ],
        remove: ["beta"],
      },
      5,
    );
    if (!next.ok) throw new Error(next.error);
    const merged = mergeObject(prev, next.visual, 5) as EntityVisual;
    expect(merged.items.map((x) => [x.id, x.fit?.score, x.t])).toEqual([
      ["acme", 90, 5],
      ["gamma", undefined, 5],
    ]);
    expect(merged.remove).toBeUndefined();
    expect(mergeSummary(new Set(["acme", "beta"]), next.visual as EntityVisual)).toBe(
      "Added 1, revised 1, removed 1 (2 in the list)",
    );
    // the previous visual is untouched
    expect(prev.items.map((x) => x.id)).toEqual(["acme", "beta"]);
  });

  it("keeps the body a revised message replaced, and the earlier one when the body did not change", () => {
    const m = (body: string, status = "draft") =>
      parseObject("message", { id: "m", to: ["x@y.example"], subject: "S", ask: "A", body, status }) as {
        ok: true;
        visual: MessageVisual;
      };
    const v1 = mergeObject(undefined, m("one").visual, 1) as MessageVisual;
    expect(v1.previous).toBeUndefined();
    const v2 = mergeObject(v1, m("two").visual, 2) as MessageVisual;
    expect(v2.previous).toBe("one");
    const v3 = mergeObject(v2, m("two", "needs-approval").visual, 3) as MessageVisual;
    expect(v3).toMatchObject({ previous: "one", status: "needs-approval" });
  });

  it("diffs two drafts by line", () => {
    expect(draftDiff("Hi\nold line\nBye", "Hi\nnew line\nBye")).toEqual([
      { op: "same", text: "Hi" },
      { op: "del", text: "old line" },
      { op: "add", text: "new line" },
      { op: "same", text: "Bye" },
    ]);
  });
});

describe("objects in RunState", () => {
  it("shows an object only once its call succeeds, and merges later calls by id", () => {
    const S = run([
      call("e1", "present_entities", { id: "t", title: "Targets", items: [acme, beta] }, 100),
      call("e2", "present_entities", { id: "t", title: "Targets", items: [{ id: "x", name: "X" }] }, 110),
    ]);
    expect(S.visuals).toHaveLength(0);
    apply(S, result("e1", 120));
    apply(S, result("e2", 130, true));
    expect(entity(S, "t").items.map((x) => x.id)).toEqual(["acme", "beta"]);
    apply(S, call("e3", "present_entities", { id: "t", title: "Targets", items: [{ id: "x", name: "X" }] }, 200));
    apply(S, result("e3", 210));
    expect(entity(S, "t").items.map((x) => x.id)).toEqual(["acme", "beta", "x"]);
    expect(S.visuals[0]?.rev).toBe(1);
    expect(cursorVerb(S)).toBe("Listing Targets");
  });

  it("joins the deliverable it names, like a view", () => {
    const S = run([
      call("b", "begin_task", { id: "dd", title: "Diligence", outline: ["Risks"] }, 10),
      result("b", 20),
      call("b2", "begin_task", { id: "other", title: "Other", outline: ["X"] }, 30),
      result("b2", 40),
      call(
        "f",
        "present_findings",
        {
          id: "flags",
          deliverable: "dd",
          title: "Flags",
          items: [{ id: "a", severity: "high", statement: "Customer concentration", evidence: [URL1] }],
        },
        50,
      ),
      result("f", 60),
    ]);
    expect(S.deliverables.find((d) => d.key === "dd")?.panels).toEqual(["v:flags"]);
    expect(S.deliverables.find((d) => d.key === "other")?.panels).toEqual([]);
  });

  it("traces item refs, and gives a message no provenance row", () => {
    const S = run([
      call("e", "present_entities", { id: "t", title: "Targets", items: [acme, beta] }, 10),
      result("e", 20),
      call("m", "present_message", { id: "m", to: ["x@y.example"], subject: "S", ask: "A", body: "B" }, 30),
      result("m", 40),
    ]);
    const [list, msg] = S.visuals;
    if (!list || !msg) throw new Error("missing visuals");
    expect(refsOf(list.visual)).toEqual([URL1]);
    expect(visualTrace(S, list).summary?.level).toBe("untraced");
    expect(visualTrace(S, msg).summary).toBeNull();
    expect(visualRows(msg.visual).footer.h).toBe(0);
  });
});

describe("messages as permissions", () => {
  const m = parseObject("message", {
    id: "m",
    to: ["Dana@BrightPath.example"],
    cc: ["sam@northwind.example"],
    subject: "Intro",
    ask: "A call",
    body: "Hi",
  }) as { ok: true; visual: MessageVisual };

  it("matches a send by its recipients and subject", () => {
    const send = "mcp__gmail__send_email";
    expect(sendsMessage(send, { to: "dana@brightpath.example", subject: "Intro" }, m.visual)).toBe(true);
    expect(
      sendsMessage(
        send,
        { to: ["Dana <dana@brightpath.example>"], cc: "sam@northwind.example", subject: "intro" },
        m.visual,
      ),
    ).toBe(true);
    // someone the draft never named, a different subject, no subject on an email, or only a cc
    expect(sendsMessage(send, { to: "dana@brightpath.example, eve@x.example", subject: "Intro" }, m.visual)).toBe(
      false,
    );
    expect(sendsMessage(send, { to: "dana@brightpath.example", subject: "Other" }, m.visual)).toBe(false);
    expect(sendsMessage(send, { to: "dana@brightpath.example" }, m.visual)).toBe(false);
    expect(sendsMessage(send, { to: "sam@northwind.example", subject: "Intro" }, m.visual)).toBe(false);
    expect(sendDiffers({ body: "Hi  \n" }, m.visual)).toBe(false);
    expect(sendDiffers({ text: "Hi, send money" }, m.visual)).toBe(true);
    expect(sendDiffers({}, m.visual)).toBe(false);
    expect(
      sendsMessage("mcp__argus__present_message", { to: "dana@brightpath.example", subject: "Intro" }, m.visual),
    ).toBe(false);
  });
});

describe("the sourcing fixture", () => {
  const events = loadSession("sourcing");
  const S = run(events);

  it("folds the screened list, revised by id", () => {
    const list = entity(S, "targets");
    expect(list.items.map((x) => x.id)).toEqual(["brightpath", "medlo", "tidewell", "kinto", "ardent"]);
    expect(list.items.find((x) => x.id === "medlo")?.fit?.score).toBe(79);
    expect(entityLayout(list).rows.map((r) => r.item.id)).toEqual([
      "brightpath",
      "medlo",
      "ardent",
      "kinto",
      "tidewell",
    ]);
  });

  it("orders findings worst first and counts the open ones", () => {
    const flags = S.visuals.find((v) => v.id === "v:bp-flags")?.visual as FindingVisual;
    expect(findingLayout(flags).rows.map((r) => r.item.id)).toEqual(["breach", "concentration", "pricing", "founder"]);
    expect(severityCounts(flags.items)).toEqual({ critical: 1, high: 1, medium: 1, low: 0, info: 0 });
  });

  it("draws the envelope on the send's permission card and marks the message sent", () => {
    const c = S.controls.get("c1");
    expect(c?.envelope?.id).toBe("v:intro-dana");
    expect(c?.envelope?.message).toMatchObject({ status: "needs-approval", deadline: "Thu Oct 22" });
    expect(c?.envelope?.message.previous).toContain("next week");
    const msg = S.visuals.find((v) => v.id === "v:intro-dana")?.visual as MessageVisual;
    expect(msg.status).toBe("sent");
    expect(S.deliverables[0]?.panels).toEqual(["v:targets", "v:bp-flags", "v:intro-dana"]);
  });

  it("stays a draft while the send waits, and when the send is refused", () => {
    const tl = new Timeline();
    tl.load(events);
    tl.seek(11_000);
    expect(messageIn(tl.state).status).toBe("needs-approval");
    expect(tl.state.controls.get("c1")?.status).toBe("pending");
    tl.seek(20_000);
    tl.seek(11_000);
    expect(messageIn(tl.state).status).toBe("needs-approval");
    const refused = run(
      events.map((e) =>
        e.type === "user" && JSON.stringify(e).includes('"toolu_send"')
          ? ({
              ...e,
              message: {
                content: [{ type: "tool_result", tool_use_id: "toolu_send", content: "denied", is_error: true }],
              },
            } as AgentEvent)
          : e,
      ),
    );
    expect(messageIn(refused).status).toBe("needs-approval");
  });

  it("says what changed on the Board in the objects' own words", () => {
    const profile = { ...DEFAULT_PROFILE, id: "a", name: "Scout" };
    const [w] = buildBoard([{ profile, state: S }], 20_000, { a: 8_600 });
    expect(w?.visual?.id).toBe("v:targets");
    expect(w?.delta?.text).toBe("+2 done · new bottom line · +4 findings, 1 critical · message sent");
    // the lead list on a tile: the top three by fit
    const tile = w?.visual?.visual as EntityVisual;
    expect(tile.items.map((x) => x.id)).toEqual(["brightpath", "medlo", "ardent"]);
    expect(tile.note).toContain("Top 3 of 5 by fit");
  });

  it("puts objects on the canvas sized to their rows", () => {
    const scene = buildScene(S, Number.POSITIVE_INFINITY);
    for (const id of ["v:targets", "v:bp-flags", "v:intro-dana"]) {
      const n = scene.nodes.find((x) => x.id === id);
      if (n?.type !== "visual") throw new Error(`no node ${id}`);
      const { w, h } = visualSize(n.visual);
      expect(n).toMatchObject({ w, h });
      const r = visualRows(n.visual);
      expect(r.footer.y + r.footer.h).toBe(h);
    }
  });
});

describe("object layout and degradation", () => {
  const msg = parseObject("message", {
    id: "m",
    to: ["a@x.example", "b@x.example"],
    subject: "Subject",
    ask: "A call next week",
    deadline: "Fri",
    body: "One\nTwo\nThree\nFour\nFive\nSix",
  }) as { ok: true; visual: MessageVisual };

  it("folds a message's body away on a tile but keeps the ask", () => {
    const card = messageLayout({ ...msg.visual, previous: "Zero" });
    expect(card.fields.map((f) => f.label)).toEqual(["To", "Subject"]);
    expect(card.body?.lines).toEqual(["One", "Two", "Three", "Four…"]);
    expect(card.changed).not.toBeNull();
    const tile = degradeVisual({ ...msg.visual, previous: "Zero" }, "tile") as MessageVisual;
    expect(tile.body).toBe("");
    expect(tile.ask).toBe("A call next week");
    expect(messageLayout(tile).body).toBeNull();
    expect(visualSize(tile).h).toBeLessThan(visualSize(msg.visual).h);
  });

  it("keeps the worst findings on a tile", () => {
    const f = parseObject("finding", {
      id: "f",
      title: "Flags",
      items: ["low", "info", "critical", "medium", "high", "low"].map((severity, i) => ({
        id: `f${i}`,
        severity,
        statement: `Finding ${i}`,
      })),
    }) as { ok: true; visual: FindingVisual };
    const tile = degradeVisual(f.visual, "tile") as FindingVisual;
    expect(tile.items.map((x) => x.severity)).toEqual(["low", "critical", "medium", "high"]);
    expect(degradeVisual(f.visual, "card")).toBe(f.visual);
  });

  it("wraps text to lines, ending in an ellipsis past the limit", () => {
    expect(wrapText("one two three four", 9)).toEqual(["one two", "three", "four"]);
    expect(wrapText("one two three four", 9, 2)).toEqual(["one two", "three…"]);
    expect(wrapText("a\n\nb", 9)).toEqual(["a", "", "b"]);
  });
});
