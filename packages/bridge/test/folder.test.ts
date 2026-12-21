import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { CODING_INSTRUCTIONS, RESEARCH_INSTRUCTIONS, TASK_INSTRUCTIONS } from "@argus/core";
import { describe, expect, it } from "vitest";
import { AttachmentStore, buildContent } from "../src/attachments.ts";
import { fakeRuntime } from "../src/runtime/fake.ts";
import { CODING_TOOLS, SessionManager } from "../src/runtime/manager.ts";
import type { Runtime, RuntimeInit } from "../src/runtime/types.ts";
import { createBridge } from "../src/server.ts";
import { QUESTION_SCENARIO, testConfig, tmpRuns, waitFor } from "./helpers.ts";

/** A fake runtime that remembers the options each agent started with. */
function watched(): { runtime: Runtime; starts: RuntimeInit["options"][] } {
  const inner = fakeRuntime(QUESTION_SCENARIO, { speed: 1000 });
  const starts: RuntimeInit["options"][] = [];
  return {
    starts,
    runtime: {
      name: "fake",
      start: (init) => {
        starts.push(init.options);
        return inner.start(init);
      },
    },
  };
}
/** A folder that is a git repository with one commit, on `branch`. */
function repo(branch = "main"): string {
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
const isReq = (e: { type: string; subtype?: string }) => e.type === "argus" && e.subtype === "control_request";

describe("a session in a folder you choose", () => {
  it("starts its agents there, says where in its recording, and keeps its own files out of the folder", async () => {
    const runs = tmpRuns();
    const project = repo("feat/cart");
    const w = watched();
    const mgr = new SessionManager(testConfig(runs), w.runtime);
    const s = mgr.create("Pick a color", {}, [], { cwd: project });
    await waitFor(() => s.events.find(isReq));
    // the agent runs in the project; what the user attaches goes to the session's own folder
    expect(w.starts[0]).toMatchObject({ cwd: project, attachmentsDir: join(runs, "work", s.id) });
    expect(s.events[0]).toMatchObject({ subtype: "header", cwd: project, branch: "feat/cart" });
    expect((s.events[0] as { repo?: string }).repo?.endsWith("/project")).toBe(true);
    // so the fleet groups it with that repository and branch
    expect(mgr.list()[0]).toMatchObject({ id: s.id, cwd: project, branch: "feat/cart", open: true });
    expect(mgr.list()[0]?.repo).toBe((s.events[0] as { repo?: string }).repo);
    expect(readdirSync(project)).toEqual([".git"]);

    // a branch switched during the turn is recorded when the turn ends
    execFileSync("git", ["-C", project, "checkout", "-q", "-b", "fix/total"], { stdio: "ignore" });
    const req = s.events.find(isReq) as { id: string };
    s.respond(req.id, { kind: "question", answers: { "Which color?": "Blue" } });
    await waitFor(() => s.status === "idle");
    expect(mgr.list()[0]).toMatchObject({ branch: "fix/total" });
    mgr.closeAll();

    // picked up again after a restart, it works in the same folder
    const again = watched();
    const later = new SessionManager(testConfig(runs), again.runtime);
    const r = later.resume(s.id);
    r.send("And why?");
    await waitFor(() => again.starts.length === 1);
    expect(again.starts[0]).toMatchObject({ cwd: project });
    r.close();

    // deleting the session removes its recording, never the folder it worked in
    later.delete(s.id);
    expect(existsSync(project)).toBe(true);
    expect(existsSync(join(project, ".git"))).toBe(true);
    expect(later.list()).toEqual([]);
    later.closeAll();
  });

  it("refuses to pick a session up again once its folder is gone", async () => {
    const runs = tmpRuns();
    const project = repo();
    const mgr = new SessionManager(testConfig(runs), watched().runtime);
    const s = mgr.create("Pick a color", {}, [], { cwd: project });
    await waitFor(() => s.events.find(isReq));
    mgr.closeAll();
    rmSync(project, { recursive: true });
    const later = new SessionManager(testConfig(runs), watched().runtime);
    expect(() => later.resume(s.id)).toThrow(/folder this session worked in is gone/);
    expect(() => later.fork(s.id)).toThrow(/is gone/);
    later.closeAll();
  });

  it("sets its agents up for coding: the coding brief and tools, not the research ones", async () => {
    const project = repo();
    const w = watched();
    const mgr = new SessionManager(testConfig(tmpRuns()), w.runtime);
    const s = mgr.create("Pick a color", {}, [], { cwd: project });
    await waitFor(() => s.events.find(isReq));
    const coding = w.starts[0] as RuntimeInit["options"];
    expect(coding.appendSystemPrompt).toContain(CODING_INSTRUCTIONS);
    expect(coding.appendSystemPrompt).toContain(TASK_INSTRUCTIONS);
    expect(coding.appendSystemPrompt).not.toContain(RESEARCH_INSTRUCTIONS);
    expect(coding.appendSystemPrompt).not.toContain("declare_claim");
    // Claude Code's coding tools are back; its scheduling and app tools stay off
    for (const t of CODING_TOOLS) expect(coding.disallowedTools).not.toContain(t);
    expect(coding.disallowedTools).toEqual(expect.arrayContaining(["CronCreate", "SendMessage", "Artifact"]));
    // nothing more runs without asking than in a research session
    s.close();
    const research = mgr.create("Pick a color");
    await waitFor(() => research.events.find(isReq));
    const plain = w.starts[1] as RuntimeInit["options"];
    expect(coding.allowedTools).toEqual(plain.allowedTools);
    expect(coding.permissionMode).toBe(plain.permissionMode);
    expect(plain.appendSystemPrompt).toContain(RESEARCH_INSTRUCTIONS);
    expect(plain.appendSystemPrompt).not.toContain(CODING_INSTRUCTIONS);
    expect(plain.disallowedTools).toEqual(expect.arrayContaining(CODING_TOOLS));
    mgr.closeAll();
  });

  it("without a folder, works in its own as before", async () => {
    const runs = tmpRuns();
    const w = watched();
    const mgr = new SessionManager(testConfig(runs), w.runtime);
    const s = mgr.create("Pick a color");
    await waitFor(() => s.events.find(isReq));
    expect(w.starts[0]?.cwd).toBe(join(runs, "work", s.id));
    expect(w.starts[0]?.attachmentsDir).toBeUndefined();
    expect((s.events[0] as { cwd?: string }).cwd).toBeUndefined();
    mgr.closeAll();
  });

  it("tells the agent where attached files are by full path when they are not in its folder", async () => {
    const runs = tmpRuns();
    const store = new AttachmentStore(join(runs, "uploads"));
    const csv = await store.save(
      Object.assign(Readable.from([Buffer.from("a,b\n")]), { headers: {} }) as never,
      "data.csv",
    );
    const own = join(runs, "work", "s1");
    const { content, refs } = buildContent("Look", [csv], own, true);
    const text = (content as { text?: string }[]).at(-1)?.text ?? "";
    expect(text).toContain(`- ${join(own, "attachments/data.csv")}`);
    expect(text).toContain("outside your working folder");
    expect(refs[0]?.path).toBe("attachments/data.csv");
  });
});

describe("choosing the folder over HTTP", () => {
  it("takes a full path to a folder that exists, and says what is wrong with any other", async () => {
    const cfg = testConfig(tmpRuns());
    const w = watched();
    const mgr = new SessionManager(cfg, w.runtime);
    const { server } = createBridge(cfg, mgr);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;
    const { token } = (await (await fetch(`${base}/api/token`)).json()) as { token: string };
    const start = (cwd: unknown) =>
      fetch(`${base}/api/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-argus-token": token },
        body: JSON.stringify({ prompt: "Pick a color", cwd }),
      });
    const file = join(cfg.runsDir, "a-file");
    writeFileSync(file, "x");

    for (const [cwd, why] of [
      ["relative/path", /full path/],
      [join(cfg.runsDir, "nowhere"), /no folder at/],
      [file, /no folder at/],
      ["", /full path/],
      [42, /full path/],
    ] as const) {
      const res = await start(cwd);
      expect(res.status).toBe(400);
      expect(await res.text()).toMatch(why);
    }
    expect(w.starts).toHaveLength(0);

    // a trailing slash is dropped, and ~ is the home folder
    const project = repo();
    expect((await start(`${project}/`)).status).toBe(200);
    await waitFor(() => w.starts.length === 1);
    expect(w.starts[0]?.cwd).toBe(project);
    mgr.active?.close();
    expect((await start("~")).status).toBe(200);
    await waitFor(() => w.starts.length === 2);
    expect(w.starts[1]?.cwd).toBe(homedir());
    mgr.closeAll();
    server.close();
  });
});
