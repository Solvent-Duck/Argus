import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseJsonl } from "@argus/core";
import { describe, expect, it } from "vitest";
import { createRelay, LIMITS } from "../../relay/src/index.ts";
import { Inbox } from "../src/runtime/inbox.ts";
import { RelayPuller, relayTarget } from "../src/runtime/relay.ts";
import { checkout, sharing, tmpRuns } from "./helpers.ts";

const HOOK = fileURLToPath(new URL("../src/hook.ts", import.meta.url));
const WRITE = "w".repeat(40);
const READ = "r".repeat(40);
const run = promisify(execFile);

async function relay(port = 0, dataDir?: string): Promise<{ url: string; server: Server }> {
  const server = createRelay({ writeToken: WRITE, readToken: READ, ...(dataDir ? { dataDir } : {}) });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}
const post = (url: string, body: string, token = WRITE) =>
  fetch(`${url}/ingest`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body });
const pull = (url: string, after = 0, token = READ, epoch = "") =>
  fetch(`${url}/pull?after=${after}&epoch=${epoch}`, { headers: { authorization: `Bearer ${token}` } });
const line = (n: number, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    provider: "claude",
    t: 1_797_800_000_000 + n,
    payload: {
      session_id: "cloud-1",
      cwd: "/workspace/shop",
      hook_event_name: "UserPromptSubmit",
      prompt: `Turn ${n}`,
    },
    ...over,
  });
const inboxLines = (dir: string) =>
  readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .flatMap((f) => readFileSync(join(dir, f), "utf8").trim().split("\n"))
    .map((l) => JSON.parse(l));

describe("the relay, given a folder", () => {
  type Page = { epoch: string; next: number; lines: string[] };
  const page = async (r: Promise<Response>) => (await (await r).json()) as Page;
  const prompts = (p: Page) => p.lines.map((l) => JSON.parse(l).payload.prompt);

  it("keeps uncollected lines through a restart, and the count they are numbered in", async () => {
    const dir = join(tmpRuns(), "data");
    const one = await relay(0, dir);
    await post(one.url, `${line(1)}\n${line(2)}\n`);
    const first = await page(pull(one.url));
    await post(one.url, line(3));
    one.server.close();

    const two = await relay(0, dir);
    // a bridge that had the first two is given only the third
    const next = await page(pull(two.url, first.next, READ, first.epoch));
    expect(next.epoch).toBe(first.epoch);
    expect(prompts(next)).toEqual(["Turn 3"]);
    // everything collected, then another restart: numbers go on, so nothing new looks old
    await pull(two.url, next.next, READ, next.epoch);
    two.server.close();
    const three = await relay(0, dir);
    await post(three.url, line(4));
    const last = await page(pull(three.url, next.next, READ, next.epoch));
    expect(prompts(last)).toEqual(["Turn 4"]);
    expect(last.next).toBe(4);
    three.server.close();
  });

  it("starts with what it can read when it was cut off while writing", async () => {
    const dir = join(tmpRuns(), "data");
    const one = await relay(0, dir);
    await post(one.url, line(1));
    one.server.close();
    appendFileSync(join(dir, "lines.jsonl"), '{"seq":2,"text":"{\\"prov');
    const two = await relay(0, dir);
    expect(prompts(await page(pull(two.url)))).toEqual(["Turn 1"]);
    two.server.close();
    writeFileSync(join(dir, "lines.jsonl"), "not json at all");
    const three = await relay(0, dir);
    await post(three.url, line(5));
    expect(prompts(await page(pull(three.url)))).toEqual(["Turn 5"]);
    three.server.close();
  });
});

describe("the relay", () => {
  it("lets the write token only add and the read token only collect", async () => {
    const { url, server } = await relay();
    expect(await (await fetch(`${url}/health`)).text()).toBe("ok");
    expect((await post(url, line(1), READ)).status).toBe(401);
    expect((await post(url, line(1), "")).status).toBe(401);
    expect((await pull(url, 0, WRITE)).status).toBe(401);
    expect((await fetch(`${url}/pull`)).status).toBe(401);
    expect((await fetch(`${url}/anything`)).status).toBe(404);
    expect((await post(url, "x".repeat(LIMITS.request + 10))).status).toBe(413);
    expect((await post(url, 'not json\n{"provider":"Bad Name","payload":{}}\n{"provider":"claude"}\n')).status).toBe(
      400,
    );
    server.close();
  });

  it("holds lines until the bridge has collected them, each saying where it came from", async () => {
    const { url, server } = await relay();
    expect((await post(url, `${line(1, { host: "cloud-box" })}\n${line(2)}\n`)).status).toBe(204);
    const first = (await (await pull(url)).json()) as { epoch: string; next: number; lines: string[] };
    expect(first.next).toBe(2);
    expect(first.lines.map((l) => JSON.parse(l).host)).toEqual(["cloud-box", expect.stringMatching(/127\.0\.0\.1/)]);
    // asked again from the start, they are still there: nothing is lost if the bridge did not get them
    expect(((await (await pull(url)).json()) as { lines: string[] }).lines).toHaveLength(2);
    // once the bridge says how far it got, those are gone and only newer ones come
    await post(url, line(3));
    const next = (await (await pull(url, first.next, READ, first.epoch)).json()) as { next: number; lines: string[] };
    expect(next.lines.map((l) => JSON.parse(l).payload.prompt)).toEqual(["Turn 3"]);
    expect(((await (await pull(url)).json()) as { lines: string[] }).lines).toHaveLength(1);
    // a count that belongs to another run of the relay is not trusted: nothing held is dropped for it
    await post(url, line(4));
    const stale = (await (await pull(url, 99, READ, "an-older-run")).json()) as { lines: string[] };
    expect(stale.lines).toHaveLength(2);
    expect(((await (await pull(url)).json()) as { lines: string[] }).lines).toHaveLength(2);
    server.close();
  });
});

describe("collecting from the relay", () => {
  it("puts new lines in the inbox, never twice, and starts again when the relay restarts", async () => {
    const first = await relay();
    const dir = join(tmpRuns(), "inbox");
    mkdirSync(dir);
    const puller = new RelayPuller({ url: `${first.url}/`, token: READ }, dir);
    await post(first.url, `${line(1)}\n${line(2)}\n`);
    expect(await puller.pull()).toBe(2);
    expect(await puller.pull()).toBe(0);
    await post(first.url, line(3));
    expect(await puller.pull()).toBe(1);
    expect(inboxLines(dir).map((l) => l.payload.prompt)).toEqual(["Turn 1", "Turn 2", "Turn 3"]);

    // a bridge that restarts carries on from where it had got to
    await post(first.url, line(4));
    const again = new RelayPuller({ url: first.url, token: READ }, dir);
    expect(await again.pull()).toBe(1);

    // a relay that restarts counts from one again; the bridge notices and misses nothing
    const port = Number(new URL(first.url).port);
    await new Promise((r) => first.server.close(r));
    expect(await again.pull()).toBe(0); // unreachable: it waits and tries again
    const second = await relay(port);
    await post(second.url, line(5));
    expect(await again.pull()).toBe(1);
    expect(inboxLines(dir).map((l) => l.payload.prompt)).toEqual(["Turn 1", "Turn 2", "Turn 3", "Turn 4", "Turn 5"]);
    second.server.close();
  });

  it("carries a session from a hook, through the relay, onto the bridge's record of it", async () => {
    const { url, server } = await relay();
    const runs = tmpRuns();
    const dir = join(runs, "inbox");
    mkdirSync(dir);
    const cwd = checkout("Acme/shop");
    const child = run(process.execPath, [HOOK, "claude"], {
      env: {
        ...process.env,
        ...sharing(join(tmpRuns(), "home"), "Acme/shop"),
        ARGUS_HOSTED: "",
        ARGUS_URL: url,
        ARGUS_TOKEN: WRITE,
        ARGUS_TASK: "cloud-task",
      },
    });
    child.child.stdin?.end(
      JSON.stringify({
        session_id: "cloud-9",
        cwd,
        hook_event_name: "UserPromptSubmit",
        prompt: "From the cloud",
      }),
    );
    await child;
    expect(await new RelayPuller({ url, token: READ }, dir).pull()).toBe(1);
    const inbox = new Inbox({ dir, runsDir: runs, git: () => ({ repo: "/wrong" }) });
    inbox.poll();
    const evs = parseJsonl(readFileSync(join(runs, "claude-cloud-9.jsonl"), "utf8"));
    expect(evs[0]).toMatchObject({ subtype: "header", origin: "external", task: "cloud-task", cwd });
    expect((evs[0] as { host?: string }).host).toBeTruthy();
    expect((evs[0] as { repo?: string }).repo).not.toBe("/wrong");
    expect(inbox.summaries().get("claude-cloud-9")).toMatchObject({ title: "From the cloud", status: "running" });
    server.close();
  });

  it("is not contacted at all while Argus is local only", async () => {
    const { url, server } = await relay();
    await post(url, line(1));
    const dir = join(tmpRuns(), "inbox");
    mkdirSync(dir);
    let calls = 0;
    server.on("request", () => calls++);
    let local = true;
    const puller = new RelayPuller(
      { url, token: READ },
      dir,
      () => true,
      () => !local,
    );
    expect(await puller.pull()).toBe(0);
    await expect(puller.answer(`ask-7-${"ab".repeat(8)}`, { kind: "permission", behavior: "allow" })).rejects.toThrow(
      /local only/,
    );
    expect(calls).toBe(0);
    // naming a repository takes effect without a restart
    local = false;
    expect(await puller.pull()).toBe(1);
    server.close();
  });

  it("finds the relay from the environment or from relay.json", () => {
    expect(relayTarget({ ARGUS_RELAY_URL: "https://r", ARGUS_RELAY_TOKEN: "t" }, "/nowhere")).toEqual({
      url: "https://r",
      token: "t",
    });
    expect(relayTarget({}, "/nowhere")).toBeNull();
  });
});
