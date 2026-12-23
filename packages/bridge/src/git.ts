// Reads a repository's history for the fleet's git tree: its branches, the recent commits behind them, and one commit
// with its diff. Read-only, and it never runs anything the repository's own config names (external diffs, text
// conversions, signature checks).

import { execFile } from "node:child_process";
import type { GitCommit, GitCommitDetail, RepoHistory } from "@argus/core";

const COMMITS = 400;
const BRANCHES = 60;
const FILES = 200;
const LINES_PER_FILE = 600;

const git = (repo: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile(
      "git",
      ["-C", repo, "--no-optional-locks", ...args],
      { encoding: "utf8", timeout: 8000, maxBuffer: 32 * 1024 * 1024 },
      (err, out) => (err ? reject(err) : resolve(out)),
    ),
  );
const quiet = (repo: string, args: string[]) => git(repo, args).catch(() => "");

/** Fields apart by a unit separator, commits by a record separator: neither can be in a commit's text by accident. */
const FORMAT = "%H%x1f%P%x1f%ct%x1f%an%x1f%s";
function commitFrom(line: string): GitCommit | null {
  const [sha = "", parents = "", t = "", author = "", subject = ""] = line.split("\x1f");
  return sha ? { sha, parents: parents.split(" ").filter(Boolean), t: Number(t) * 1000, author, subject } : null;
}

/** The branch the others come from: what the remote calls its default, else `main` or `master`. */
async function trunkOf(repo: string, refs: ReadonlyMap<string, string>): Promise<string> {
  const head = (await quiet(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).trim();
  const name = head.replace(/^origin\//, "") || ["main", "master"].find((n) => refs.has(n) || refs.has(`origin/${n}`));
  return name || (await quiet(repo, ["branch", "--show-current"])).trim();
}

/** Branches (local ones, and the remote's where there is no local one) and the newest commits they reach. */
export async function readHistory(repo: string): Promise<RepoHistory | null> {
  const listed = await quiet(repo, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)%1f%(objectname)%1f%(committerdate:unix)",
    "refs/heads",
    "refs/remotes/origin",
  ]);
  const refs = new Map<string, string>();
  const when = new Map<string, number>();
  for (const line of listed.split("\n")) {
    const [ref = "", sha = "", t = ""] = line.split("\x1f");
    const name = ref.replace(/^refs\/(heads|remotes)\//, "");
    if (!sha || ref === "refs/remotes/origin/HEAD") continue;
    refs.set(name, sha);
    when.set(name, Number(t) * 1000);
  }
  if (!refs.size) return null;
  const trunk = await trunkOf(repo, refs);
  // the trunk as far as it has got: work is merged on the remote before a local copy is brought up to date
  const [here, there] = [refs.get(trunk), refs.get(`origin/${trunk}`)];
  let tip = here ?? there;
  if (here && there && here !== there) {
    const behind = await git(repo, ["merge-base", "--is-ancestor", here, there]).then(
      () => true,
      () => false,
    );
    if (behind) tip = there;
  }
  if (!tip) return null;
  const branches: RepoHistory["branches"] = [];
  const named = new Set([trunk]);
  // local names come first where both exist
  for (const [ref, sha] of [...refs].sort(([a], [b]) => +a.startsWith("origin/") - +b.startsWith("origin/"))) {
    const name = ref.replace(/^origin\//, "");
    if (named.has(name)) continue;
    named.add(name);
    branches.push({ name, sha, t: when.get(ref) ?? 0 });
  }
  branches.sort((a, b) => b.t - a.t);
  const shown = branches.slice(0, BRANCHES);
  const log = await quiet(repo, [
    "log",
    `--max-count=${COMMITS}`,
    "--date-order",
    "--no-show-signature",
    `--format=${FORMAT}`,
    tip,
    ...shown.map((b) => b.sha),
    "--",
  ]);
  return { repo, trunk, tip, branches: shown, commits: log.split("\n").flatMap((l) => commitFrom(l) ?? []) };
}

/** One commit in full: its message, and each file's changed lines against its first parent. */
export async function readCommit(repo: string, sha: string): Promise<GitCommitDetail | null> {
  if (!/^[0-9a-f]{7,64}$/.test(sha)) return null;
  const head = await quiet(repo, ["show", "--no-patch", "--no-show-signature", `--format=${FORMAT}%x1e%b`, sha, "--"]);
  const [line = "", body = ""] = head.split("\x1e");
  const commit = commitFrom(line);
  if (!commit) return null;
  const patch = await quiet(repo, [
    "show",
    "--first-parent",
    "-m",
    "--patch",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-show-signature",
    "--format=",
    sha,
    "--",
  ]);
  const files = patch
    .split(/^diff --git /m)
    .slice(1)
    .map((part): GitCommitDetail["files"][number] => {
      const lines = part.replace(/\n$/, "").split("\n");
      const at = lines.findIndex((l) => l.startsWith("@@"));
      const top = at < 0 ? lines : lines.slice(0, at);
      const body = at < 0 ? [] : lines.slice(at);
      const name = (mark: string) =>
        top
          .find((l) => l.startsWith(`${mark} `))
          ?.slice(4)
          // git ends a name that has spaces in it with a tab
          .replace(/^[ab]\/|\t$/g, "");
      const [was, now] = [name("---"), name("+++")];
      const moved = top.find((l) => l.startsWith("rename to "))?.slice(10);
      const file =
        moved ??
        (now && now !== "/dev/null" ? now : was) ??
        (/^a\/(.*) b\/\1$/.exec(lines[0] ?? "")?.[1] || lines[0] || "");
      return {
        file,
        added: body.filter((l) => l.startsWith("+")).length,
        removed: body.filter((l) => l.startsWith("-")).length,
        lines: body.slice(0, LINES_PER_FILE),
        ...(body.length > LINES_PER_FILE ? { more: body.length - LINES_PER_FILE } : {}),
      };
    });
  return {
    ...commit,
    body: body.trim(),
    files: files.slice(0, FILES),
    ...(files.length > FILES ? { moreFiles: files.length - FILES } : {}),
  };
}
