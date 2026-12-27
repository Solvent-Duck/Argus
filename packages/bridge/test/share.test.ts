import { execFile, execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { sharedRepositories } from "../src/share.ts";
import { checkout, sharing, tmpRuns } from "./helpers.ts";

const HOOK = fileURLToPath(new URL("../src/hook.ts", import.meta.url));
const CLI = fileURLToPath(new URL("../src/share.ts", import.meta.url));
const run = promisify(execFile);

const undo: (() => void)[] = [];
afterEach(() => {
  for (const fn of undo.splice(0)) fn();
});

/** Somewhere outside: every request that reaches it, whatever it asks, with its body. */
async function outside(status = 204) {
  const seen: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push(`${req.method} ${req.url} ${body}`);
    res.writeHead(status).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  undo.push(() => server.close());
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

/** Runs the hook with an address set, as a session's `UserPromptSubmit` unless told otherwise. */
async function fire(
  url: string,
  env: Record<string, string>,
  payload: Record<string, unknown>,
  provider = "claude",
  ...more: string[]
) {
  const child = run(process.execPath, [HOOK, provider, ...more], {
    env: { ...process.env, ARGUS_HOSTED: "", ARGUS_INBOX: "", ARGUS_URL: url, ARGUS_TOKEN: "t".repeat(43), ...env },
  });
  child.child.stdin?.end(JSON.stringify({ session_id: "s", hook_event_name: "UserPromptSubmit", ...payload }));
  return (await child).stdout;
}
const kept = (home: string) =>
  readdirSync(join(home, "inbox")).flatMap((f) =>
    readFileSync(join(home, "inbox", f), "utf8")
      .trim()
      .split("\n"),
  );

describe("what may leave this machine", () => {
  it("is nothing until a repository is named, whatever address is set", async () => {
    const { url, seen } = await outside();
    const home = join(tmpRuns(), "home");
    const env = { ARGUS_HOME: home, CLAUDE_PROJECT_DIR: "" };
    const cwd = checkout("Corp/secret");
    await fire(url, env, { cwd, prompt: "Private" });
    // the address in a file is no different from one in the environment
    writeFileSync(join(home, "remote.json"), JSON.stringify({ url, token: "t".repeat(43) }));
    await fire("", env, { cwd, prompt: "Private" });
    expect(seen).toEqual([]);
    // it is kept here, for a bridge on this machine, and nothing waits to be sent
    expect(kept(home)).toHaveLength(2);
    expect(existsSync(join(home, "outbox"))).toBe(false);
  });

  it("is only what was named", async () => {
    const { url, seen } = await outside();
    const env = sharing(join(tmpRuns(), "home"), "Acme/shop", "Mine/*");
    for (const repository of ["acme/Shop", "mine/one", "Mine/two"])
      await fire(url, env, { cwd: checkout(repository), prompt: repository });
    expect(seen).toHaveLength(3);
    for (const repository of ["Acme/shop-internal", "Corp/shop", "Mine-too/one"])
      await fire(url, env, { cwd: checkout(repository), prompt: repository });
    // a folder in no repository, one with no origin, and one that does not exist
    const bare = join(tmpRuns(), "bare");
    execFileSync("git", ["init", "-q", bare]);
    for (const cwd of [tmpRuns(), bare, "/nowhere", undefined]) await fire(url, env, { cwd, prompt: "Where?" });
    expect(seen).toHaveLength(3);
  });

  it("is nothing when the list cannot be read or names everything", async () => {
    const { url, seen } = await outside();
    const home = join(tmpRuns(), "home");
    const env = sharing(home);
    const cwd = checkout("Acme/shop");
    for (const text of [
      "",
      "not json",
      "null",
      '{"repositories":"Acme/shop"}',
      '{"repositories":["*","*/*","Acme",7]}',
    ]) {
      writeFileSync(join(home, "share.json"), text);
      await fire(url, env, { cwd });
      expect(sharedRepositories(home)).toEqual([]);
    }
    // the environment names repositories only for a project's own copy of the hook
    await fire(url, { ...env, ARGUS_SHARE: "Acme/shop" }, { cwd });
    expect(seen).toEqual([]);
  });

  it("leaves out a session that is also in another repository, and what it opens in one", async () => {
    const { url, seen } = await outside();
    const env = sharing(join(tmpRuns(), "home"), "Acme/shop");
    const [cwd, secret] = [checkout("Acme/shop"), checkout("Corp/secret")];
    await fire(url, { ...env, CLAUDE_PROJECT_DIR: secret }, { cwd });
    await fire(url, env, { workspace_roots: [cwd, secret] }, "cursor");
    const read = (tool_input: Record<string, unknown>) =>
      fire(url, env, { cwd, hook_event_name: "PostToolUse", tool_name: "Read", tool_input, tool_response: "text" });
    await read({ file_path: join(secret, "src/new/plan.md") });
    await read({ path: secret });
    await read({ file_path: "../../secret.md" });
    // a repository named by the environment is not the one the folder is in
    await fire(url, { ...env, GIT_DIR: join(cwd, ".git") }, { cwd: secret });
    expect(seen).toEqual([]);
    await read({ file_path: join(cwd, "src/new/plan.md") });
    await read({ file_path: "README.md" });
    expect(seen).toHaveLength(2);
  });

  it("covers a request for permission, which then waits here", async () => {
    const { url, seen } = await outside();
    const home = join(tmpRuns(), "home");
    const env = { ...sharing(home, "Acme/shop"), CLAUDE_CODE_ENTRYPOINT: "cli" };
    const ask = {
      cwd: checkout("Corp/secret"),
      hook_event_name: "PermissionRequest",
      tool_name: "Bash",
      tool_input: { command: "ls" },
    };
    const asked = fire(url, env, ask, "claude", "answer");
    const asks = join(home, "asks");
    await expect.poll(() => (existsSync(asks) ? readdirSync(asks).length : 0), { timeout: 5000 }).toBe(1);
    await fire(url, env, { ...ask, hook_event_name: "Stop" });
    expect(await asked).toBe("");
    expect(seen).toEqual([]);
  });

  it("holds what still waited to be sent to the list as it is now", async () => {
    const home = join(tmpRuns(), "home");
    const shop = checkout("Acme/shop");
    const other = checkout("Acme/other");
    const env = sharing(home, "Acme/*");
    const away = await outside(503);
    await fire(away.url, env, { cwd: other, prompt: "Other" });
    await fire(away.url, env, { cwd: shop, prompt: "Shop" });
    expect(readdirSync(join(home, "outbox"))).toHaveLength(2);
    // one written by a hook from before there was a list, in a folder of no repository
    writeFileSync(
      join(home, "outbox/0-old.json"),
      `${JSON.stringify({ provider: "claude", payload: { prompt: "Old" } })}\n`,
    );

    sharing(home, "Acme/shop");
    const { url, seen } = await outside();
    await fire(url, env, { cwd: shop, prompt: "Again" });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/Shop[\s\S]*Again/);
    expect(seen[0]).not.toMatch(/Other|Old/);
    expect(readdirSync(join(home, "outbox"))).toEqual([]);
  });
});

describe("npm run share", () => {
  it("names repositories, takes them off, and goes back to local only", () => {
    const home = join(tmpRuns(), "home");
    const share = (...args: string[]) => {
      try {
        const out = execFileSync(process.execPath, [CLI, ...args], {
          encoding: "utf8",
          stdio: "pipe",
          env: { ...process.env, ARGUS_HOME: home },
        });
        return { code: 0, out };
      } catch (e) {
        return { code: (e as { status: number }).status, out: (e as { stderr: string }).stderr };
      }
    };
    expect(share().out).toContain("Local only");
    expect(existsSync(home)).toBe(false);
    share("allow", "Acme/shop", "Mine/*");
    share("allow", "acme/SHOP");
    expect(sharedRepositories(home)).toEqual(["Acme/shop", "Mine/*"]);
    expect(statSync(join(home, "share.json")).mode & 0o777).toBe(0o600);
    for (const wrong of ["*", "*/*", "Acme", "https://github.com/Acme/shop"])
      expect(share("allow", wrong).code).toBe(2);
    expect(share("allow").code).toBe(2);
    // it is covered by `Mine/*`, so saying it was removed would be wrong
    expect(share("remove", "Mine/one")).toMatchObject({ code: 1 });
    expect(share("remove", "ACME/shop").out).toContain("Mine/*");
    expect(share("local").out).toContain("Local only");
    expect(sharedRepositories(home)).toEqual([]);
  });
});
