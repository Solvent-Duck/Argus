import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { PROJECT_HOOK, projectHookSource } from "../src/hooks.ts";
import { createIngest } from "../src/ingest.ts";
import { checkout, tmpRuns } from "./helpers.ts";

const CLI = fileURLToPath(new URL("../src/hooks.ts", import.meta.url));
const TOKEN = "t".repeat(43);
const run = promisify(execFile);
const cli = (...args: string[]) => execFileSync(process.execPath, [CLI, ...args], { encoding: "utf8", stdio: "pipe" });
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));

function projectDir(): string {
  const dir = join(tmpRuns(), "project");
  mkdirSync(dir);
  return dir;
}

describe("a project's own hooks", () => {
  it("installs a plain-JavaScript copy of the hook and the project's settings for it", () => {
    const dir = projectDir();
    mkdirSync(join(dir, ".claude"));
    const mine = {
      permissions: { allow: ["Bash(npm test)"] },
      hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] },
    };
    writeFileSync(join(dir, ".claude/settings.json"), JSON.stringify(mine));

    const out = cli("install", "claude", "--project", dir);
    expect(out).toContain("ARGUS_URL");
    // the copy runs on any Node: no types left in it, and it is the project's kind of copy
    const copy = join(dir, PROJECT_HOOK);
    execFileSync(process.execPath, ["--check", copy]);
    expect(readFileSync(copy, "utf8")).toContain("const PROJECT_COPY = true;");
    const settings = json(join(dir, ".claude/settings.json"));
    expect(settings.permissions).toEqual(mine.permissions);
    expect(settings.hooks.Stop).toHaveLength(2);
    // by the project's folder, wherever a sandbox puts it
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toBe('node "$CLAUDE_PROJECT_DIR/.argus/hook.mjs" claude');
    cli("install", "claude", "--project", dir);
    expect(json(join(dir, ".claude/settings.json"))).toEqual(settings);

    // Cursor's go beside them, run from the project's folder
    cli("install", "cursor", "--project", dir);
    const cursor = json(join(dir, ".cursor/hooks.json"));
    expect(cursor.hooks.postToolUse[0].command).toBe('node ".argus/hook.mjs" cursor');
    expect(cursor.hooks.beforeSubmitPrompt[0].command).toBe('node ".argus/hook.mjs" cursor continue');
    expect(Object.keys(cursor.hooks).some((e) => /^(pre|before)(Tool|Shell|MCP|Read)/.test(e))).toBe(false);

    // taking one provider out leaves the copy for the other; taking both out leaves the project as it was
    cli("uninstall", "cursor", "--project", dir);
    expect(existsSync(join(dir, ".cursor/hooks.json"))).toBe(false);
    expect(existsSync(copy)).toBe(true);
    cli("uninstall", "claude", "--project", dir);
    expect(json(join(dir, ".claude/settings.json"))).toEqual(mine);
    expect(existsSync(copy)).toBe(false);
  });

  it("is only for providers that read hooks from a project, and only for a folder that exists", () => {
    const fails = (...args: string[]) => {
      try {
        cli(...args);
        return 0;
      } catch (e) {
        return (e as { status: number }).status;
      }
    };
    expect(fails("install", "codex", "--project", projectDir())).toBe(2);
    expect(fails("install", "claude", "--project", join(tmpRuns(), "nowhere"))).toBe(1);
    expect(fails("install", "claude", "--project")).toBe(2);
  });

  it("makes the copy from the hook as it is, and says so if the hook has changed shape", () => {
    expect(projectHookSource()).not.toMatch(/: Record<|\bas Record</);
    expect(() => projectHookSource("const x: number = 1;")).toThrow(/PROJECT_COPY/);
  });
});

describe("this repository's own copy", () => {
  it("is the hook as it is now: after changing hook.ts, run `npm run hooks -- install claude --project .`", () => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    expect(readFileSync(join(root, PROJECT_HOOK), "utf8")).toBe(projectHookSource());
    const settings = json(join(root, ".claude/settings.json"));
    expect(settings.hooks.Stop[0].hooks[0].command).toBe('node "$CLAUDE_PROJECT_DIR/.argus/hook.mjs" claude');
  });
});

describe("the project's copy of the hook", () => {
  /** Writes the copy into a fresh project and runs it as a provider's hook would. */
  async function fire(env: Record<string, string>, home: string) {
    const dir = checkout("Acme/shop");
    cli("install", "claude", "--project", dir);
    const child = run(process.execPath, [join(dir, PROJECT_HOOK), "claude"], {
      env: { PATH: process.env.PATH ?? "", HOME: home, ARGUS_HOME: join(home, ".argus"), ...env },
    });
    child.child.stdin?.end(
      JSON.stringify({ session_id: "cloud-1", cwd: dir, hook_event_name: "UserPromptSubmit", prompt: "Hi" }),
    );
    return (await child).stdout;
  }
  async function listen() {
    const dir = join(tmpRuns(), "inbox");
    const server = createIngest({ dir, token: TOKEN });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const got = () =>
      existsSync(dir) ? readdirSync(dir).flatMap((f) => readFileSync(join(dir, f), "utf8").trim().split("\n")) : [];
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, got, server };
  }

  it("does nothing at all for someone who has not sent it anywhere", async () => {
    const home = join(tmpRuns(), "home");
    mkdirSync(home);
    expect(await fire({}, home)).toBe("");
    // no inbox appears on a machine that never asked for one
    expect(readdirSync(home)).toEqual([]);

    // a remote.json is the machine's own arrangement, for its own hook: the project's copy does not use it
    const { url, got, server } = await listen();
    mkdirSync(join(home, ".argus"));
    writeFileSync(join(home, ".argus/remote.json"), JSON.stringify({ url, token: TOKEN }));
    expect(await fire({}, home)).toBe("");
    expect(got()).toEqual([]);
    server.close();
  });

  it("reports where the environment sends it, as in a cloud sandbox", async () => {
    const home = join(tmpRuns(), "home");
    mkdirSync(home);
    const { url, got, server } = await listen();
    const env = { ARGUS_URL: url, ARGUS_TOKEN: TOKEN, ARGUS_TASK: "cloud-task" };
    // an address is not enough: the repository has to be named, and be this one
    expect(await fire(env, home)).toBe("");
    expect(await fire({ ...env, ARGUS_SHARE: "Acme/other" }, home)).toBe("");
    expect(got()).toEqual([]);
    expect(await fire({ ...env, ARGUS_SHARE: "Acme/other, acme/shop" }, home)).toBe("");
    const [line = "{}"] = got();
    expect(JSON.parse(line)).toMatchObject({ provider: "claude", task: "cloud-task", payload: { prompt: "Hi" } });
    expect(JSON.parse(line).host).toBeTruthy();
    server.close();
  });

  it("stays quiet on a machine whose own hook already reports, so nothing is reported twice", async () => {
    const home = join(tmpRuns(), "home");
    mkdirSync(join(home, ".argus/inbox"), { recursive: true });
    const { url, got, server } = await listen();
    expect(await fire({ ARGUS_URL: url, ARGUS_TOKEN: TOKEN, ARGUS_SHARE: "Acme/shop" }, home)).toBe("");
    expect(got()).toEqual([]);
    expect(readdirSync(join(home, ".argus/inbox"))).toEqual([]);
    server.close();
  });
});
