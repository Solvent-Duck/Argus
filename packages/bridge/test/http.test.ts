import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { createBridge } from "../src/server.ts";
import { QUESTION_SCENARIO, testConfig, tmpRuns } from "./helpers.ts";

let base = "";
let token = "";
let mgr: SessionManager;
let close: () => void;

beforeAll(async () => {
  const cfg = testConfig(tmpRuns());
  mgr = new SessionManager(cfg, fakeRuntime(QUESTION_SCENARIO, { speed: 1000 }));
  const { server } = createBridge(cfg, mgr);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  token = ((await (await fetch(`${base}/api/token`)).json()) as { token: string }).token;
  close = () => {
    mgr.closeAll();
    server.close();
  };
});
afterAll(() => close());

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-argus-token": token, ...headers },
    body: JSON.stringify(body),
  });

/** Reads SSE events until `until` matches or the timeout passes. */
async function readSse(
  path: string,
  until: (ev: Record<string, unknown>) => boolean,
  headers: Record<string, string> = {},
) {
  const ctl = new AbortController();
  const res = await fetch(`${base}${path}`, { headers, signal: ctl.signal });
  if (!res.body) throw new Error("no body");
  const reader = res.body.getReader();
  const out: Record<string, unknown>[] = [];
  let buf = "";
  const timer = setTimeout(() => ctl.abort(), 3000);
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += new TextDecoder().decode(value);
      for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = chunk.split("\n").find((l) => l.startsWith("data: "));
        if (!data) continue;
        const ev = JSON.parse(data.slice(6));
        out.push(ev);
        if (until(ev)) return out;
      }
    }
  } catch {
    /* aborted */
  } finally {
    clearTimeout(timer);
    ctl.abort();
  }
  return out;
}

describe("bridge HTTP", () => {
  it("requires the token on writes", async () => {
    expect((await post("/api/sessions", { prompt: "x" }, { "x-argus-token": "nope" })).status).toBe(403);
    expect(
      (await fetch(`${base}/api/sessions`, { method: "POST", headers: { "x-argus-token": token }, body: "{}" })).status,
    ).toBe(415);
  });

  it("refuses cross-site token reads", async () => {
    expect((await fetch(`${base}/api/token`, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
  });

  it("runs a session end to end and resumes the stream after Last-Event-ID", async () => {
    const res = await post("/api/sessions", { prompt: "Pick a color" });
    const { id } = (await res.json()) as { id: string };
    const first = await readSse(`/api/sessions/${id}/events`, (ev) => ev.subtype === "control_request");
    const req = first.at(-1) as { id: string; seq: number };
    expect(
      (await post(`/api/sessions/${id}/controls/${req.id}`, { response: { kind: "question", answers: "bad" } })).status,
    ).toBe(400);
    expect(
      (
        await post(`/api/sessions/${id}/controls/${req.id}`, {
          response: { kind: "question", answers: { "Which color?": "Blue" } },
        })
      ).status,
    ).toBe(200);
    const rest = await readSse(`/api/sessions/${id}/events`, (ev) => ev.type === "result", {
      "last-event-id": String(req.seq),
    });
    expect((rest[0] as { seq: number }).seq).toBe(req.seq + 1);
    expect(rest.some((e) => e.subtype === "control_response")).toBe(true);
    expect((await post(`/api/sessions/${id}/messages`, { text: "" })).status).toBe(400);
    expect((await post(`/api/sessions/${id}/settings`, { permissionMode: "bypassPermissions" })).status).toBe(400);
    expect((await post(`/api/sessions/${id}/settings`, { permissionMode: "plan", model: "haiku" })).status).toBe(200);
    expect((await fetch(`${base}/api/sessions/${id}/models`)).status).toBe(200);
    expect((await post(`/api/sessions/${id}/queue/lead.q9/cancel`, {})).status).toBe(409);
    expect((await post(`/api/sessions/${id}/close`, {})).status).toBe(200);
    expect((await post(`/api/sessions/${id}/messages`, { text: "more" })).status).toBe(409);
  });
});
