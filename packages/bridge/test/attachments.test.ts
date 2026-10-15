import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AttachmentStore, buildContent, classify, LIMITS, safeName } from "../src/attachments.ts";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { SessionManager } from "../src/runtime/manager.ts";
import { createBridge } from "../src/server.ts";
import { QUESTION_SCENARIO, testConfig, tmpRuns, waitFor } from "./helpers.ts";

const body = (buf: Buffer, headers: Record<string, string> = {}) =>
  Object.assign(Readable.from([buf]), {
    headers: { "content-length": String(buf.length), ...headers },
  }) as unknown as IncomingMessage;
// smallest valid PNG
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a0f10000000049454e44ae426082",
  "hex",
);

describe("attachments", () => {
  it("classifies by extension and sanitizes names", () => {
    expect(classify("chart.PNG")).toEqual({ kind: "image", mime: "image/png" });
    expect(classify("report.pdf")?.kind).toBe("pdf");
    expect(classify("data.csv")?.kind).toBe("text");
    expect(classify("deck.pptx")?.kind).toBe("file");
    expect(classify("tool.exe")).toBeNull();
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName("a b$(rm -rf).csv")).toBe("a b_rm -rf_.csv");
    expect(safeName("...hidden")).toBe("hidden");
  });

  it("stores uploads with a hash and refuses oversize, empty and unknown files", async () => {
    const store = new AttachmentStore(join(tmpRuns(), "uploads"));
    const a = await store.save(body(Buffer.from("x,y\n1,2\n")), "data.csv");
    expect(a).toMatchObject({ name: "data.csv", kind: "text", bytes: 8 });
    expect(a.sha256).toHaveLength(64);
    expect(store.get(a.id)?.file).toBe(a.file);
    await expect(store.save(body(Buffer.alloc(0)), "empty.txt")).rejects.toThrow(/empty/);
    await expect(store.save(body(Buffer.from("MZ")), "tool.exe")).rejects.toThrow(/can't attach/);
    await expect(
      store.save(body(Buffer.from("x"), { "content-length": String(LIMITS.image + 1) }), "big.png"),
    ).rejects.toThrow(/larger/);
    expect(store.get("../../x")).toBeNull();
    expect(() => store.resolve(["ffffffffffff"])).toThrow(/gone/);
  });

  it("builds image and PDF blocks, copies files into the work folder, and lists them in the text", async () => {
    const runs = tmpRuns();
    const store = new AttachmentStore(join(runs, "uploads"));
    const img = await store.save(body(PNG), "chart.png");
    const pdf = await store.save(body(Buffer.from("%PDF-1.4\n%%EOF\n")), "paper.pdf");
    const csv = await store.save(body(Buffer.from("a,b\n")), "data.csv");
    const csv2 = await store.save(body(Buffer.from("c,d\n")), "data.csv");
    const work = join(runs, "work", "s1");
    const { content, refs } = buildContent("Look at these", [img, pdf, csv, csv2], work);
    expect(Array.isArray(content)).toBe(true);
    const blocks = content as { type: string; text?: string }[];
    expect(blocks.map((b) => b.type)).toEqual(["image", "document", "text"]);
    expect(refs.map((r) => r.path)).toEqual([
      "attachments/chart.png",
      "attachments/paper.pdf",
      "attachments/data.csv",
      "attachments/data-2.csv",
    ]);
    expect(blocks.at(-1)?.text).toContain("./attachments/data-2.csv");
    expect(readFileSync(join(work, "attachments/data-2.csv"), "utf8")).toBe("c,d\n");
    expect(buildContent("plain", [], work).content).toBe("plain");
  });
});

describe("attachments over HTTP", () => {
  let base = "";
  let token = "";
  let mgr: SessionManager;
  let runs = "";
  let close: () => void;
  beforeAll(async () => {
    runs = tmpRuns();
    const cfg = testConfig(runs);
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

  const upload = (name: string, data: Buffer, tok = token) =>
    fetch(`${base}/api/attachments`, {
      method: "POST",
      headers: { "x-argus-token": tok, "x-filename": encodeURIComponent(name) },
      body: data,
    });

  it("needs the token, and serves images inline and other files as downloads", async () => {
    expect((await upload("a.png", PNG, "nope")).status).toBe(403);
    expect((await upload("a.exe", Buffer.from("x"))).status).toBe(415);
    const img = (await (await upload("chart.png", PNG)).json()) as { id: string; kind: string };
    expect(img.kind).toBe("image");
    const got = await fetch(`${base}/api/attachments/${img.id}`);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(got.headers.get("content-security-policy")).toContain("sandbox");
    const html = (await (await upload("page.html", Buffer.from("<script>alert(1)</script>"))).json()) as { id: string };
    const page = await fetch(`${base}/api/attachments/${html.id}`);
    expect(page.headers.get("content-type")).toBe("application/octet-stream");
    expect(page.headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("starts a session with attachments and records them on the turn", async () => {
    const csv = (await (await upload("data.csv", Buffer.from("x,y\n"))).json()) as { id: string };
    const res = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-argus-token": token },
      body: JSON.stringify({ prompt: "Summarize this", attachments: [csv.id] }),
    });
    const { id } = (await res.json()) as { id: string };
    const s = mgr.get(id);
    const turn = await waitFor(() => s?.events.find((e) => e.type === "argus" && e.subtype === "turn"));
    expect(turn).toMatchObject({ attachments: [{ name: "data.csv", kind: "text", path: "attachments/data.csv" }] });
    expect(existsSync(join(runs, "work", id, "attachments/data.csv"))).toBe(true);
    const embedded = await (await fetch(`${base}/api/recordings/${id}.jsonl?embed=1`)).text();
    expect(embedded).toContain(`"data":"${Buffer.from("x,y\n").toString("base64")}"`);
    const bad = await fetch(`${base}/api/sessions/${id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-argus-token": token },
      body: JSON.stringify({ text: "more", attachments: ["000000000000"] }),
    });
    expect(bad.status).toBe(400);
  });
});
