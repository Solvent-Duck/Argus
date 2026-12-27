#!/usr/bin/env node
// Which repositories may report off this machine: `npm run share -- list | allow <repository>… | remove <repository>… |
// local`. None may until they are named here, by `owner/name` or `owner/*` as their `origin` remote has it, so a
// repository nobody thought about stays on this machine, whatever address the hooks have been given.
//
// The list is `~/.argus/share.json`. The hook reads it for itself (`hook.ts`, which imports nothing) each time it runs,
// and holds it against the repository before anything is sent; this file only keeps it. A list that cannot be read is an
// empty one.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** `owner/name`, or `owner/*` for all of an owner's; there is no way to write "everything". As `hook.ts` has it. */
export const SHARE_ENTRY = /^[\w.-]{1,100}\/([\w.-]{1,100}|\*)$/;

const fileIn = (argusHome: string) => join(argusHome, "share.json");

export function sharedRepositories(argusHome: string): string[] {
  try {
    const list = (JSON.parse(readFileSync(fileIn(argusHome), "utf8")) as { repositories?: unknown } | null)
      ?.repositories;
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string" && SHARE_ENTRY.test(v)) : [];
  } catch {
    return [];
  }
}

function save(argusHome: string, repositories: string[]): void {
  mkdirSync(argusHome, { recursive: true, mode: 0o700 });
  const tmp = `${fileIn(argusHome)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ repositories }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, fileIn(argusHome));
}

const say = (list: string[]) =>
  list.length
    ? `May report off this machine, where an address is set: ${list.join(", ")}. Everything else stays here.`
    : "Local only: no repository may report off this machine.";

export function main(argv: string[], argusHome: string): number {
  const [action = "list", ...names] = argv;
  const now = sharedRepositories(argusHome);
  const named = action === "allow" || action === "remove";
  if (!["list", "allow", "remove", "local"].includes(action) || named !== names.length > 0) {
    console.error("Usage: share list | allow <owner/name | owner/*>… | remove <owner/name | owner/*>… | local");
    return 2;
  }
  const bad = names.filter((n) => !SHARE_ENTRY.test(n));
  if (bad.length) {
    console.error(
      `Not a repository: ${bad.join(", ")}. Write owner/name, or "owner/*" in quotes for all of an owner's.`,
    );
    return 2;
  }
  const same = (a: string) => (b: string) => a.toLowerCase() === b.toLowerCase();
  let next = now;
  if (action === "local") next = [];
  if (action === "allow") for (const n of names) if (!next.some(same(n))) next = [...next, n];
  if (action === "remove") {
    const missing = names.filter((n) => !now.some(same(n)));
    if (missing.length) {
      // taking off `a/b` while `a/*` is on would look done and change nothing
      console.error(`Not on the list: ${missing.join(", ")}. Nothing was changed. ${say(now)}`);
      return 1;
    }
    next = now.filter((n) => !names.some(same(n)));
  }
  if (action !== "list") save(argusHome, next);
  console.log(say(next));
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2), resolve(process.env.ARGUS_HOME || join(homedir(), ".argus")));
