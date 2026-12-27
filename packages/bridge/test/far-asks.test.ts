import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Asks } from "@argus/relay/asks";
import { afterEach, describe, expect, it } from "vitest";
import { createRelay } from "../../relay/src/index.ts";
import { askedHere, createIngest } from "../src/ingest.ts";
import { Inbox } from "../src/runtime/inbox.ts";
import { RelayPuller } from "../src/runtime/relay.ts";
import { checkout, sharing, tmpRuns } from "./helpers.ts";

const HOOK = fileURLToPath(new URL("../src/hook.ts", import.meta.url));
const WRITE = "w".repeat(40);
const READ = "r".repeat(40);
const ID = `ask-7-${"ab".repeat(8)}`;
const ALLOW = { kind: "permission", behavior: "allow" } as const;

const undo: (() => void)[] = [];
afterEach(() => {
  for (const fn of undo.splice(0)) fn();
});
async function up(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  undo.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const call = (url: string, method: string, token: string, body?: string) =>
  fetch(url, { method, headers: { authorization: `Bearer ${token}` }, ...(body ? { body } : {}) });

/** A bridge, and a Claude Code session on another machine that asks before a command and reports to `url`. */
function far(how: "relay" | "listener") {
  const runs = tmpRuns();
  const inbox = new Inbox({ dir: join(runs, "inbox"), runsDir: runs, git: () => ({}) });
  mkdirSync(join(runs, "inbox"), { recursive: true });
  let refresh = async () => {};
  const connect = async (): Promise<{ url: string; token: string }> => {
    if (how === "listener") {
      const asks = new Asks(() => inbox.watching(), { lapse: 500 });
      inbox.reach(askedHere(asks));
      return { url: await up(createIngest({ dir: join(runs, "inbox"), token: WRITE, asks })), token: WRITE };
    }
    const url = await up(createRelay({ writeToken: WRITE, readToken: READ, askMs: { lapse: 500 } }));
    const puller = new RelayPuller({ url, token: READ }, join(runs, "inbox"), () => inbox.watching());
    inbox.reach(puller);
    refresh = async () => void (await puller.pull());
    return { url, token: WRITE };
  };
  const summary = async () => {
    await refresh();
    inbox.poll();
    return inbox.summaries().get("claude-far");
  };
  const ask = (at: { url: string; token: string }) => {
    const home = join(tmpRuns(), "far-home");
    const env = {
      ...process.env,
      ...sharing(home, "Acme/shop"),
      ARGUS_INBOX: "",
      ARGUS_HOSTED: "",
      ARGUS_URL: at.url,
      ARGUS_TOKEN: at.token,
      CLAUDE_CODE_ENTRYPOINT: "cli",
    };
    const base = {
      session_id: "far",
      cwd: checkout("Acme/shop"),
      tool_name: "Bash",
      tool_input: { command: "npm test" },
    };
    const hook = (event: string, ...more: string[]) => {
      const child = spawn(process.execPath, [HOOK, "claude", ...more], { env });
      let out = "";
      child.stdout.on("data", (d) => {
        out += d;
      });
      child.stdin.end(JSON.stringify({ ...base, hook_event_name: event }));
      return { child, done: new Promise<string>((r) => child.on("close", () => r(out))) };
    };
    const asked = hook("PermissionRequest", "answer");
    undo.push(() => asked.child.kill("SIGKILL"));
    return { ...asked, hook };
  };
  const id = () => inbox.get("claude-far")?.events.findLast((e) => (e as { asks?: { id?: string } }).asks?.id);
  const askId = () => (id() as { asks: { id: string } } | undefined)?.asks.id ?? "";
  return { inbox, connect, summary, ask, askId };
}

describe.each(["relay", "listener"] as const)("answering a session on another machine, through the %s", (how) => {
  it("passes on what you allow, once", async () => {
    const t = far(how);
    const s = t.ask(await t.connect());
    await expect.poll(async () => (await t.summary())?.answerable, { timeout: 8000 }).toBe(true);
    expect(await t.inbox.answer("claude-far", t.askId(), ALLOW)).toBe(true);
    expect(JSON.parse(await s.done).hookSpecificOutput.decision).toEqual({ behavior: "allow" });
    expect(await t.summary()).toMatchObject({ status: "running" });
    expect(await t.inbox.answer("claude-far", t.askId(), ALLOW)).toBe(false);
  });

  it("is over when the terminal there answers, or the hook is killed", async () => {
    const [allowed, killed] = [far(how), far(how)];
    const a = allowed.ask(await allowed.connect());
    const b = killed.ask(await killed.connect());
    for (const t of [allowed, killed])
      await expect.poll(async () => (await t.summary())?.answerable, { timeout: 8000 }).toBe(true);
    await a.hook("PostToolUse").done;
    b.child.kill("SIGKILL");
    expect(await a.done).toBe("");
    for (const t of [allowed, killed]) {
      await expect.poll(async () => (await t.summary())?.status, { timeout: 8000 }).toBe("running");
      expect(await t.inbox.answer("claude-far", t.askId(), ALLOW)).toBe(false);
    }
  });
});

describe("the relay's requests", () => {
  it("are answered only with the bridge's token, and only while they wait", async () => {
    const url = await up(createRelay({ writeToken: WRITE, readToken: READ, askMs: { wait: 100, take: 200 } }));
    const at = `${url}/asks/${ID}`;
    const answer = JSON.stringify(ALLOW);
    expect((await call(at, "POST", READ)).status).toBe(401);
    expect(await (await call(at, "POST", WRITE)).json()).toEqual({ watching: false });
    // an agent holds the write token: it must not be able to approve what it asked for
    expect((await call(`${at}/answer`, "POST", WRITE, answer)).status).toBe(401);
    expect((await call(at, "GET", READ)).status).toBe(401);
    expect((await call(`${at}/answer`, "POST", READ, "not json")).status).toBe(400);
    expect((await call(`${url}/asks/ask-7-zz`, "GET", WRITE)).status).toBe(404);
    // nobody took it in time: it is not left lying for later
    expect((await call(`${at}/answer`, "POST", READ, answer)).status).toBe(409);
    expect(await (await call(at, "GET", WRITE)).json()).toEqual({ watching: false });

    await call(`${url}/pull?watching=1`, "GET", READ);
    const waiting = call(at, "GET", WRITE);
    const given = call(`${at}/answer`, "POST", READ, answer);
    expect(await (await waiting).json()).toEqual({ watching: true, answer: ALLOW });
    await call(at, "DELETE", WRITE);
    expect((await given).status).toBe(204);
    const page = (await (await call(`${url}/pull`, "GET", READ)).json()) as { asks: unknown };
    expect(page.asks).toEqual({ open: [], over: [ID] });
  });

  it("are only shown when the relay does not know of them", async () => {
    const t = far("listener");
    const url = await up(createIngest({ dir: join(tmpRuns(), "inbox"), token: WRITE }));
    expect(await t.ask({ url, token: WRITE }).done).toBe("");
  });
});
