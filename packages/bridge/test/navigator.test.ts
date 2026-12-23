import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Linear } from "../src/linear.ts";
import { type Brain, type NavEvent, Navigator, readCanvas, wordBrain } from "../src/navigator.ts";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { createBridge } from "../src/server.ts";
import { QUESTION_SCENARIO, testConfig, tmpRuns } from "./helpers.ts";

const id = "claude-0000-abcdefgh";
const runsDir = tmpRuns();
const summary = { id, title: "Fix the cart", updated: Date.now(), turns: 1, status: "requires_action" } as never;
const canvas = () => readCanvas({ list: () => [summary], live: () => undefined, runsDir, linear: new Linear("", "") });
const ask = async (brain: Brain, message = "cart", signal = new AbortController().signal) => {
  const heard: NavEvent[] = [];
  const nav = new Navigator(brain, canvas);
  await nav.ask(message, { at: "all", seen: [`agent/${id}`] }, false, (e) => heard.push(e), signal);
  return heard;
};
const brain = (run: Brain["ask"]): Brain => ({ reset() {}, ask: run });

describe("the navigator", () => {
  beforeAll(() => writeFileSync(join(runsDir, `${id}.jsonl`), ""));

  it("tells the model what is in front of the person, and moves only to what is there", async () => {
    let told = "";
    let back = "";
    const heard = await ask(
      brain(async (_m, view, tools) => {
        told = view;
        back = await tools.go(["agent/abcdefgh", "agent/made-up"]);
      }),
    );
    expect(told).toContain('agent/abcdefgh  AGENT WAITING "Fix the cart"');
    expect(heard).toEqual([{ go: [{ at: `agent/${id}`, name: "Fix the cart" }] }]);
    expect(back).toContain("Nothing is at: agent/made-up");
  });

  it("sends links in full, and leaves one to nowhere as words", async () => {
    const say = "[Cart](agent/abcdefgh) and [that](agent/made-up), see [docs](https://a.b).";
    expect(await ask(brain((_m, _v, _t, out) => out(say)))).toEqual([
      { say: `[Cart](agent/${id}) and that, see [docs](https://a.b).` },
    ]);
  });

  it("answers one question at a time, says what failed, and is quiet when stopped", async () => {
    const fails = brain(async () => {
      throw new Error("no login");
    });
    expect(await ask(fails)).toEqual([{ error: "no login" }]);
    expect(await ask(fails, "x", AbortSignal.abort())).toEqual([]);

    let done = () => {};
    const nav = new Navigator(
      brain(() => new Promise<void>((r) => (done = r))),
      canvas,
    );
    const heard: NavEvent[] = [];
    const put = () => nav.ask("x", { at: "all", seen: [] }, false, (e) => heard.push(e), new AbortController().signal);
    const first = put();
    await put();
    expect(heard).toEqual([{ error: expect.stringContaining("still answering") }]);
    await new Promise((r) => setTimeout(r, 20));
    done();
    await first;
  });

  it("finds by words where there is no model", async () => {
    expect(await ask(wordBrain, "fix the cart")).toContainEqual({ go: [{ at: `agent/${id}`, name: "Fix the cart" }] });
  });
});

describe("over http", () => {
  let base = "";
  let close = () => {};
  beforeAll(async () => {
    const cfg = testConfig(tmpRuns());
    const mgr = new SessionManager(cfg, fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
    const { server } = createBridge(cfg, mgr);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
    close = () => {
      mgr.closeAll();
      server.close();
    };
  });
  afterAll(() => close());

  it("serves the canvas as text", async () => {
    const r = await fetch(`${base}/api/canvas`);
    expect(r.headers.get("content-type")).toContain("text/plain");
    expect(await r.text()).toMatch(/^all: 0 repositories/);
    expect(await (await fetch(`${base}/api/canvas?find=cart`)).text()).toContain('Nothing has "cart"');
  });

  it("answers a line at a time, to this page only", async () => {
    const { token } = (await (await fetch(`${base}/api/token`)).json()) as { token: string };
    const post = (body: unknown, t = token) =>
      fetch(`${base}/api/navigator`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-argus-token": t },
        body: JSON.stringify(body),
      });
    const view = { at: "all", seen: [] };
    expect((await post({ text: "cart", view }, "nope")).status).toBe(403);
    expect((await post({ text: "cart" })).status).toBe(400);
    const lines = (await (await post({ text: "cart", view })).text()).trim().split("\n");
    expect(lines.map((l) => JSON.parse(l))).toContainEqual({ say: 'Nothing has "cart".' });
  });
});
