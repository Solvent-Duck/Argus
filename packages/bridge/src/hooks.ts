#!/usr/bin/env node
// Installs and removes the hooks that report a provider's sessions to Argus.
//
//   npm run hooks -- show claude                    print what would be added, change nothing
//   npm run hooks -- install claude                 add Argus's hooks to ~/.claude/settings.json
//   npm run hooks -- uninstall claude               take them out again
//   --settings <file>                               another settings file (a project's .claude/settings.json)
//
// Only Argus's own entries are touched: they are recognised by the path of the hook command they run.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOOK_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "hook.ts");

/** The Claude Code hook events Argus maps (core `ingest/claude.ts`). */
export const CLAUDE_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "Notification",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "SessionEnd",
] as const;

type Json = Record<string, unknown>;
interface Group {
  matcher?: string;
  hooks?: { type?: string; command?: string; async?: boolean; timeout?: number }[];
}

export const claudeCommand = (hookFile = HOOK_FILE) => `node "${hookFile}" claude`;

const isOurs = (g: Group, hookFile: string) => (g.hooks ?? []).some((h) => (h.command ?? "").includes(hookFile));

/** Claude Code settings without Argus's hooks. Everything else is left as it was. */
export function withoutClaudeHooks(settings: Json, hookFile = HOOK_FILE): Json {
  const hooks = { ...((settings.hooks as Record<string, Group[]> | undefined) ?? {}) };
  for (const [event, groups] of Object.entries(hooks)) {
    const kept = (Array.isArray(groups) ? groups : []).filter((g) => !isOurs(g, hookFile));
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  const { hooks: _, ...rest } = settings;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

/**
 * Claude Code settings with one Argus hook per event, after the user's own. Each runs in the background (`async`),
 * so it never holds up a tool call, and installing twice leaves one copy.
 */
export function withClaudeHooks(settings: Json, hookFile = HOOK_FILE): Json {
  const clean = withoutClaudeHooks(settings, hookFile);
  const hooks = { ...((clean.hooks as Record<string, Group[]> | undefined) ?? {}) };
  for (const event of CLAUDE_EVENTS)
    hooks[event] = [
      ...(hooks[event] ?? []),
      { hooks: [{ type: "command", command: claudeCommand(hookFile), async: true, timeout: 10 }] },
    ];
  return { ...clean, hooks };
}

function main(argv: string[]): number {
  const [action, provider] = argv;
  const at = argv.indexOf("--settings");
  const file = resolve(
    at >= 0 && argv[at + 1] ? (argv[at + 1] as string) : join(homedir(), ".claude", "settings.json"),
  );
  if (!["show", "install", "uninstall"].includes(action ?? "") || provider !== "claude") {
    console.error("Usage: hooks show|install|uninstall claude [--settings <file>]");
    return 2;
  }
  let current: Json = {};
  if (existsSync(file)) {
    try {
      current = JSON.parse(readFileSync(file, "utf8")) as Json;
    } catch {
      console.error(`${file} is not valid JSON; fix it first, nothing was changed.`);
      return 1;
    }
  }
  if (action === "show") {
    console.log(`Would add to ${file}:`);
    console.log(JSON.stringify({ hooks: withClaudeHooks({}).hooks }, null, 2));
    return 0;
  }
  const next = action === "install" ? withClaudeHooks(current) : withoutClaudeHooks(current);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.argus-tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, file);
  console.log(
    action === "install"
      ? `Added Argus's hooks for ${CLAUDE_EVENTS.length} events to ${file}. New Claude Code sessions report to ~/.argus/inbox.`
      : `Removed Argus's hooks from ${file}.`,
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exit(main(process.argv.slice(2)));
