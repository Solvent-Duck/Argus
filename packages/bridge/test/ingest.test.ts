import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseHookLine, parseJsonl } from "@argus/core";
import { describe, expect, it } from "vitest";
import { createIngest, INGEST_LIMIT, ingestToken } from "../src/ingest.ts";
import { Inbox } from "../src/runtime/inbox.ts";
import { repositoryAt } from "../src/runtime/sessions.ts";
import { checkout, sharing, tmpRuns } from "./helpers.ts";

const HOOK = fileURLToPath(new URL("../src/hook.ts", import.meta.url));
const TOKEN = "t".repeat(43);
const run = promisify(execFile);

async function listen(dir: string): Promise<{ url: string; server: Server }> {
  const server = createIngest({ dir, token: TOKEN });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}
const send = (url: string, body: string, token = TOKEN, path = "/ingest", method = "POST") =>
  fetch(`${url}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/x-ndjson" },
    ...(method === "POST" ? { body } : {}),
  });
const line = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    provider: "claude",
    t: 1_797_800_000_000,
    payload: { session_id: "far-1", cwd: "/srv/shop", hook_event_name: "UserPromptSubmit", prompt: "Fix it" },
    ...over,
  });
const inboxLines = (dir: string) =>
  readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .flatMap((f) => readFileSync(join(dir, f), "utf8").trim().split("\n"))
    .map((l) => JSON.parse(l));

describe("the ingest listener", () => {
  it("takes hook lines with the token and nothing else", async () => {
    const dir = join(tmpRuns(), "inbox");
    const { url, server } = await listen(dir);
    expect((await send(url, line(), "wrong".repeat(9))).status).toBe(401);
    expect((await send(url, line(), "")).status).toBe(401);
    expect((await send(url, line(), TOKEN, "/api/sessions")).status).toBe(404);
    expect((await send(url, "", TOKEN, "/ingest", "GET")).status).toBe(404);
    expect((await send(url, "x".repeat(INGEST_LIMIT + 10))).status).toBe(413);
    expect((await send(url, 'not json\n{"provider":"nobody","payload":{}}\n')).status).toBe(400);

    // a line from another machine keeps the name it gave; one without a name gets the address it came from
    const res = await send(
      url,
      `${line({ host: "build-box", repo: "/srv/shop", branch: "main" })}\nnot a line\n${line()}\n`,
    );
    expect(res.status).toBe(204);
    const got = inboxLines(dir);
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ provider: "claude", host: "build-box", repo: "/srv/shop", branch: "main" });
    expect(got[1].host).toMatch(/127\.0\.0\.1/);
    // the file is the user's alone, like the ones the local hooks write
    const [name = ""] = readdirSync(dir);
    expect(statSync(join(dir, name)).mode & 0o077).toBe(0);
    server.close();
  });

  it("keeps its token in a file only the owner can read, and keeps using it", () => {
    const file = join(tmpRuns(), "home", "ingest-token");
    const token = ingestToken(file);
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(statSync(file).mode & 0o077).toBe(0);
    expect(ingestToken(file)).toBe(token);
  });
});

describe("a session on another machine", () => {
  it("is recorded with the machine, repository and branch its hook reported, without looking here", () => {
    const runs = tmpRuns();
    const dir = join(runs, "inbox");
    mkdirSync(dir);
    let looked = 0;
    const inbox = new Inbox({
      dir,
      runsDir: runs,
      git: () => {
        looked++;
        return { repo: "/wrong", branch: "wrong" };
      },
    });
    const far = { host: "build-box", repo: "/srv/shop", branch: "main", repository: "Acme/shop" };
    writeFileSync(
      join(dir, "claude-2026-12-21.jsonl"),
      `${line(far)}\n${line({ ...far, branch: "fix/cart", payload: { session_id: "far-1", cwd: "/srv/shop", hook_event_name: "Stop", last_assistant_message: "Done." } })}\n`,
    );
    inbox.poll(Date.parse("2026-12-21T12:00:00Z"));
    expect(looked).toBe(0);
    const evs = parseJsonl(readFileSync(join(runs, "claude-far-1.jsonl"), "utf8"));
    expect(evs[0]).toMatchObject({
      subtype: "header",
      host: "build-box",
      repo: "/srv/shop",
      branch: "main",
      repository: "Acme/shop",
      cwd: "/srv/shop",
    });
    // the branch it switched to shows when its turn ends
    expect(inbox.summaries().get("claude-far-1")).toMatchObject({
      host: "build-box",
      repo: "/srv/shop",
      branch: "fix/cart",
      repository: "Acme/shop",
    });
    // a name that is not one is left out, not shown
    expect(parseHookLine(line({ ...far, repository: "<b>not/a/name</b>" }))).not.toHaveProperty("repository");
  });
});

describe("a session on this machine", () => {
  it("is given its repository's name by looking at the folder's remote, so it sits with the same one elsewhere", () => {
    const runs = tmpRuns();
    const dir = join(runs, "inbox");
    const project = join(runs, "project");
    mkdirSync(dir);
    mkdirSync(project);
    const git = (...args: string[]) => execFileSync("git", ["-C", project, ...args], { stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "start");
    expect(repositoryAt(project, 1)).toBe("");
    git("remote", "add", "origin", "git@github.com:Acme/shop.git");
    // asked again too soon, the answer is the remembered one
    expect(repositoryAt(project, 2)).toBe("");
    expect(repositoryAt(project, 10 * 60_000)).toBe("Acme/shop");

    const inbox = new Inbox({ dir, runsDir: runs });
    writeFileSync(
      join(dir, "claude-2026-12-22.jsonl"),
      `${line({ payload: { session_id: "near-1", cwd: project, hook_event_name: "UserPromptSubmit", prompt: "Hi" } })}\n`,
    );
    inbox.poll(Date.parse("2026-12-22T12:00:00Z"));
    expect(inbox.summaries().get("claude-near-1")).toMatchObject({ repository: "Acme/shop", branch: "main" });
    // the recording keeps only the folder: the name is looked up, so a recording made before this has one too
    const evs = parseJsonl(readFileSync(join(runs, "claude-near-1.jsonl"), "utf8"));
    expect(evs[0]).not.toHaveProperty("repository");
  });
});

describe("a session's title", () => {
  it("is the first thing someone said to it, not what the provider wrapped around a prompt", () => {
    const runs = tmpRuns();
    const dir = join(runs, "inbox");
    mkdirSync(dir);
    const inbox = new Inbox({ dir, runsDir: runs, git: () => ({}) });
    const prompt = (session_id: string, text: string, t: number) =>
      line({ t, payload: { session_id, cwd: "/srv/shop", hook_event_name: "UserPromptSubmit", prompt: text } });
    const lines = [
      // the first prompt is only an event; the second has a reminder in front of the person's words
      prompt("t-1", "<side-sessions-event>A session ended a turn.</side-sessions-event>", 1_797_900_000_000),
      prompt("t-1", "<system-reminder>\nThe pull request merged.\n</system-reminder>\n\nwhats next", 1_797_900_001_000),
      // nobody has said anything yet: the title says what happened instead of showing tags
      prompt("t-2", "<bash-input>npm test</bash-input><bash-stdout>ok</bash-stdout>", 1_797_900_002_000),
      prompt(
        "t-3",
        "Background (from the session that started this one):\nArgus has hooks.\n\nTask:\nRun the pre-check.",
        1_797_900_003_000,
      ),
    ];
    writeFileSync(join(dir, "claude-2026-12-22.jsonl"), `${lines.join("\n")}\n`);
    inbox.poll(Date.parse("2026-12-22T12:00:00Z"));
    const titles = Object.fromEntries([...inbox.summaries()].map(([id, s]) => [id, s?.title]));
    expect(titles).toEqual({
      "claude-t-1": "whats next",
      "claude-t-2": "npm test ok",
      "claude-t-3": "Run the pre-check.",
    });
  });
});

describe("the hook command, reporting to another machine", () => {
  /** A folder that is a git repository with one commit, on `branch`. */
  function repo(branch: string): string {
    const dir = join(tmpRuns(), "project");
    mkdirSync(dir);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        stdio: "ignore",
      });
    git("init", "-q", "-b", branch);
    git("commit", "-q", "--allow-empty", "-m", "start");
    return dir;
  }
  const hook = async (input: string, env: Record<string, string>) => {
    const child = run(process.execPath, [HOOK, "claude"], { env: { ...process.env, ARGUS_HOSTED: "", ...env } });
    child.child.stdin?.end(input);
    return (await child).stdout;
  };

  it("posts the line with this machine's name and where the agent is, instead of writing a file", async () => {
    const dir = join(tmpRuns(), "inbox");
    const local = join(tmpRuns(), "local-inbox");
    const { url, server } = await listen(dir);
    const project = repo("feat/remote");
    // the address can hold a credential; only the repository's name is sent
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://me:a-secret@github.com/Acme/shop.git"]);
    const out = await hook(
      JSON.stringify({ session_id: "s1", cwd: project, hook_event_name: "UserPromptSubmit", prompt: "Hi" }),
      {
        ...sharing(join(tmpRuns(), "home"), "acme/*"),
        ARGUS_URL: `${url}/`,
        ARGUS_TOKEN: TOKEN,
        ARGUS_INBOX: local,
        ARGUS_TASK: "checkout",
      },
    );
    expect(out).toBe("");
    const [got] = inboxLines(dir);
    expect(got).toMatchObject({ provider: "claude", task: "checkout", host: hostname(), branch: "feat/remote" });
    expect(got.repo.endsWith("/project")).toBe(true);
    expect(got.repository).toBe("Acme/shop");
    expect(JSON.stringify(got)).not.toContain("a-secret");
    expect(got.payload.prompt).toBe("Hi");
    // nothing was written on this side
    expect(() => readdirSync(local)).toThrow();
    server.close();
  });

  it("reads where to report from a file, and stays quiet when it cannot get through", async () => {
    const dir = join(tmpRuns(), "inbox");
    const { url, server } = await listen(dir);
    const home = join(tmpRuns(), "home");
    const env = sharing(home, "Acme/shop");
    writeFileSync(join(home, "remote.json"), JSON.stringify({ url, token: TOKEN }));
    const input = JSON.stringify({ session_id: "s2", cwd: checkout("Acme/shop"), hook_event_name: "Stop" });
    expect(await hook(input, { ...env, ARGUS_URL: "", ARGUS_TOKEN: "" })).toBe("");
    expect(inboxLines(dir)).toHaveLength(1);

    // a wrong token, then a bridge that is not there: the agent's hook still exits cleanly
    expect(await hook(input, { ...env, ARGUS_URL: url, ARGUS_TOKEN: "nope" })).toBe("");
    server.close();
    expect(await hook(input, { ...env, ARGUS_URL: url, ARGUS_TOKEN: TOKEN })).toBe("");
    expect(inboxLines(dir)).toHaveLength(1);
  });

  it("keeps what did not get through and sends it, in order, with the next report that does", async () => {
    const dir = join(tmpRuns(), "inbox");
    const home = join(tmpRuns(), "home");
    const gone = await listen(dir);
    const { port } = new URL(gone.url);
    await new Promise((r) => gone.server.close(r));
    const env = sharing(home, "Acme/shop");
    const cwd = checkout("Acme/shop");
    const say = (prompt: string) =>
      hook(JSON.stringify({ session_id: "s3", cwd, hook_event_name: "UserPromptSubmit", prompt }), {
        ...env,
        ARGUS_INBOX: "",
        ARGUS_URL: gone.url,
        ARGUS_TOKEN: TOKEN,
      });
    await say("one");
    await say("two");
    const outbox = join(home, "outbox");
    expect(readdirSync(outbox)).toHaveLength(2);
    expect(statSync(outbox).mode & 0o777).toBe(0o700);

    const back = createIngest({ dir, token: TOKEN });
    await new Promise<void>((r) => back.listen(Number(port), "127.0.0.1", r));
    await say("three");
    expect(inboxLines(dir).map((l) => l.payload.prompt)).toEqual(["one", "two", "three"]);
    expect(readdirSync(outbox)).toEqual([]);
    back.close();
  });
});
