import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tmpRuns } from "./helpers.ts";

const HOOK = fileURLToPath(new URL("../src/hook.ts", import.meta.url));
const AGENT = fileURLToPath(new URL("./fake-hooked-agent.mjs", import.meta.url));

/** Runs fake agents, each started by the one before it, and gives every reported session's parent. */
function run(home: string, agents: [provider: string, sessions: string][], env: Record<string, string> = {}) {
  execFileSync(process.execPath, [AGENT, HOOK, ...agents.flat()], {
    env: { PATH: process.env.PATH ?? "", HOME: home, ARGUS_HOME: join(home, ".argus"), ...env },
  });
  const inbox = join(home, ".argus/inbox");
  const parents: Record<string, string | null> = {};
  for (const f of readdirSync(inbox).filter((f) => f.endsWith(".jsonl")))
    for (const text of readFileSync(join(inbox, f), "utf8").trim().split("\n")) {
      const line = JSON.parse(text);
      parents[`${line.provider}-${line.payload.session_id ?? line.payload.conversationId}`] = line.parent ?? null;
    }
  return parents;
}
const home = () => {
  const dir = join(tmpRuns(), "home");
  mkdirSync(dir);
  return dir;
};

describe.skipIf(process.platform === "win32")("who started a session, from the process tree", () => {
  it("links an agent to the agent whose command started it, whatever the providers", () => {
    // Codex starts Claude Code, which starts Antigravity: none of them is told who its parent is
    expect(
      run(home(), [
        ["codex", "lead"],
        ["claude", "worker"],
        ["antigravity", "helper"],
      ]),
    ).toEqual({ "codex-lead": null, "claude-worker": "codex-lead", "antigravity-helper": "claude-worker" });
  });

  it("does not link agents that were only started from the same place", () => {
    const dir = home();
    run(dir, [["codex", "one"]]);
    expect(run(dir, [["codex", "two"]])).toEqual({ "codex-one": null, "codex-two": null });
    // the first agent has ended, so the note beside its process is gone
    expect(readdirSync(join(dir, ".argus/lineage")).filter((f) => f.startsWith("p-"))).toHaveLength(1);
  });

  it("names the session a process is on now, when one process holds several", () => {
    expect(
      run(home(), [
        ["codex", "first,second"],
        ["claude", "worker"],
      ])["claude-worker"],
    ).toBe("codex-second");
  });

  it("takes the parent a session was told of, which is exact where the process tree is not", () => {
    // the process is on its second session, but the provider says the first one started the worker
    const parents = run(home(), [
      ["codex", "first,second"],
      ["claude@codex-first", "worker"],
    ]);
    expect(parents["claude-worker"]).toBe("codex-first");
  });

  it("is not misled by a parent inherited through an agent in between", () => {
    // Claude Code tells its commands who started them; Codex passes that on unchanged to what it starts
    const parents = run(
      home(),
      [
        ["codex", "lead"],
        ["claude", "worker"],
      ],
      { ARGUS_PARENT: "claude-top" },
    );
    expect(parents).toEqual({ "codex-lead": "claude-top", "claude-worker": "codex-lead" });
  });

  it("trusts a note only for the process that left it: a process id comes round again", () => {
    const dir = home();
    const notes = join(dir, ".argus/lineage");
    mkdirSync(notes, { recursive: true });
    // this test's own process is an ancestor of the agent it starts
    const started = execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
    }).trim();
    writeFileSync(join(notes, `p-${process.pid}.json`), JSON.stringify({ session: "codex-gone", start: "long ago" }));
    expect(run(dir, [["claude", "a"]])["claude-a"]).toBeNull();
    writeFileSync(join(notes, `p-${process.pid}.json`), JSON.stringify({ session: "codex-here", start: started }));
    expect(run(dir, [["claude", "b"]])["claude-b"]).toBe("codex-here");
  });

  it("leaves nothing behind for a session Argus hosts itself", () => {
    const dir = home();
    execFileSync(process.execPath, [AGENT, HOOK, "claude", "hosted"], {
      env: { PATH: process.env.PATH ?? "", HOME: dir, ARGUS_HOME: join(dir, ".argus"), ARGUS_HOSTED: "1" },
    });
    expect(existsSync(join(dir, ".argus"))).toBe(false);
  });
});
