import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { readCommit, readHistory } from "../src/git.ts";

const repo = mkdtempSync(join(tmpdir(), "argus-git-"));
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env }).trim();
const commit = (file: string, text: string, message: string) => {
  writeFileSync(join(repo, file), text);
  git("add", ".");
  git("commit", "-m", message);
  return git("rev-parse", "HEAD");
};

describe("reading a repository", () => {
  let first = "";
  let onBranch = "";
  beforeAll(() => {
    git("init", "-b", "main");
    first = commit("a.ts", "one\ntwo\n", "Start");
    git("checkout", "-b", "pay");
    onBranch = commit("my file.ts", "x\n", "Add payments\n\nWith a reason.");
    git("checkout", "main");
    git("merge", "--no-ff", "-m", "Merge branch 'pay'", "pay");
  });

  it("gives the trunk, the other branches and the commits behind them, newest first", async () => {
    const h = await readHistory(repo);
    expect(h).toMatchObject({
      trunk: "main",
      tip: git("rev-parse", "main"),
      branches: [{ name: "pay", sha: onBranch }],
    });
    expect(h?.commits.map((c) => c.subject)).toEqual(["Merge branch 'pay'", "Add payments", "Start"]);
    expect(h?.commits[0]?.parents).toEqual([first, onBranch]);
  });

  it("gives a commit's message and each file's lines, a merge against the branch it went into", async () => {
    const c = await readCommit(repo, onBranch);
    expect(c).toMatchObject({ subject: "Add payments", body: "With a reason.", author: "Test" });
    expect(c?.files).toEqual([{ file: "my file.ts", added: 1, removed: 0, lines: ["@@ -0,0 +1 @@", "+x"] }]);
    expect((await readCommit(repo, git("rev-parse", "main")))?.files.map((f) => f.file)).toEqual(["my file.ts"]);
  });

  it("shows nothing for a folder without git, a commit that is not there, or a name that is not a hash", async () => {
    expect(await readHistory(mkdtempSync(join(tmpdir(), "argus-plain-")))).toBeNull();
    expect(await readCommit(repo, "0".repeat(40))).toBeNull();
    expect(await readCommit(repo, "--output=x")).toBeNull();
    expect(await readCommit(repo, "main")).toBeNull();
  });
});
