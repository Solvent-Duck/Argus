#!/usr/bin/env node
// Installs and removes the hooks that report a provider's sessions to Argus.
//
//   npm run hooks -- show <provider>                print what would be added, change nothing
//   npm run hooks -- install <provider>             add Argus's hooks to the provider's hook file
//   npm run hooks -- uninstall <provider>           take them out again
//   --settings <file>                               another file (a project's own hook file)
//
// Providers: claude (~/.claude/settings.json), codex (~/.codex/hooks.json), cursor (~/.cursor/hooks.json) and
// antigravity (~/.gemini/config/hooks.json). Only Argus's own entries are touched: they are recognised by the path
// of the hook command they run. Every hook only reports; none decides whether a tool may run.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOOK_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "hook.ts");

type Json = Record<string, unknown>;
interface Handler {
  type?: string;
  command?: string;
  async?: boolean;
  timeout?: number;
}
interface Group {
  matcher?: string;
  hooks?: Handler[];
}

export interface HookProvider {
  /** the file its hooks live in */
  file(env: NodeJS.ProcessEnv): string;
  /** the events Argus maps (core `ingest/<provider>.ts`) */
  events: readonly string[];
  with(settings: Json, hookFile: string): Json;
  without(settings: Json, hookFile: string): Json;
  /** what the user still has to do, or should know, after installing */
  note?: string;
}

const command = (hookFile: string, provider: string, reply = "") =>
  `node "${hookFile}" ${provider}${reply ? ` ${reply}` : ""}`;
const isOurs = (h: Handler | undefined, hookFile: string) => (h?.command ?? "").includes(hookFile);
const dropEmpty = (hooks: Record<string, unknown[]>, rest: Json): Json =>
  Object.keys(hooks).length ? { ...rest, hooks } : rest;

/** Claude Code's shape, which Codex shares: `hooks.<Event>` is a list of groups, each with its own `hooks` list. */
function grouped(provider: string, events: readonly string[], handler: Omit<Handler, "command">) {
  const without = (settings: Json, hookFile: string): Json => {
    const hooks = { ...((settings.hooks as Record<string, Group[]> | undefined) ?? {}) };
    for (const [event, groups] of Object.entries(hooks)) {
      const kept = (Array.isArray(groups) ? groups : []).filter(
        (g) => !(g.hooks ?? []).some((h) => isOurs(h, hookFile)),
      );
      if (kept.length) hooks[event] = kept;
      else delete hooks[event];
    }
    const { hooks: _, ...rest } = settings;
    return dropEmpty(hooks, rest);
  };
  /** One Argus hook per event, after the user's own; installing twice leaves one copy. */
  const add = (settings: Json, hookFile: string): Json => {
    const clean = without(settings, hookFile);
    const hooks = { ...((clean.hooks as Record<string, Group[]> | undefined) ?? {}) };
    for (const event of events)
      hooks[event] = [
        ...(hooks[event] ?? []),
        { hooks: [{ type: "command", command: command(hookFile, provider), ...handler }] },
      ];
    return { ...clean, hooks };
  };
  return { with: add, without };
}

const CLAUDE_EVENTS = [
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

// the events codex-cli 0.136 knows; an event it does not know could fail the whole file
const CODEX_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "SubagentStart",
  "SubagentStop",
  "Stop",
] as const;

// only events that report: Cursor's "before" hooks on tools decide whether the call runs, and Argus must not
const CURSOR_EVENTS = [
  "sessionStart",
  "beforeSubmitPrompt",
  "postToolUse",
  "postToolUseFailure",
  "afterAgentResponse",
  "stop",
  "sessionEnd",
] as const;

const ANTIGRAVITY_EVENTS = ["SessionStart", "PreInvocation", "PreToolUse", "PostToolUse", "Stop"] as const;
/** Antigravity names each set of hooks; this one is Argus's. */
const ANTIGRAVITY_NAME = "argus";

export const HOOK_PROVIDERS: Record<string, HookProvider> = {
  claude: {
    file: () => join(homedir(), ".claude", "settings.json"),
    events: CLAUDE_EVENTS,
    // in the background, so it never holds up a tool call
    ...grouped("claude", CLAUDE_EVENTS, { async: true, timeout: 10 }),
  },
  codex: {
    file: (env) => join(env.CODEX_HOME || join(homedir(), ".codex"), "hooks.json"),
    events: CODEX_EVENTS,
    ...grouped("codex", CODEX_EVENTS, { timeout: 10 }),
    note: "Codex skips new hooks until you trust them: open Codex and run /hooks once.",
  },
  cursor: {
    file: () => join(homedir(), ".cursor", "hooks.json"),
    events: CURSOR_EVENTS,
    // `hooks.<event>` is a flat list of commands
    without: (settings, hookFile) => {
      const hooks = { ...((settings.hooks as Record<string, Handler[]> | undefined) ?? {}) };
      for (const [event, list] of Object.entries(hooks)) {
        const kept = (Array.isArray(list) ? list : []).filter((h) => !isOurs(h, hookFile));
        if (kept.length) hooks[event] = kept;
        else delete hooks[event];
      }
      const { hooks: _, ...rest } = settings;
      return dropEmpty(hooks, rest);
    },
    with: (settings, hookFile) => {
      const clean = HOOK_PROVIDERS.cursor?.without(settings, hookFile) ?? settings;
      const hooks = { ...((clean.hooks as Record<string, Handler[]> | undefined) ?? {}) };
      for (const event of CURSOR_EVENTS)
        hooks[event] = [
          ...(hooks[event] ?? []),
          // the prompt hook must answer, or Cursor holds the prompt back; "continue" lets it through unchanged.
          // The session-start hook answers with the environment that tells child agents who started them.
          {
            command: command(
              hookFile,
              "cursor",
              event === "beforeSubmitPrompt" ? "continue" : event === "sessionStart" ? "session-env" : "",
            ),
            timeout: 10,
          },
        ];
      return { version: 1, ...clean, hooks };
    },
    note: "Cursor calls show when they finish, and a session waiting on a permission is not shown: the hooks that would say so are the ones that decide, which Argus leaves alone.",
  },
  antigravity: {
    file: () => join(homedir(), ".gemini", "config", "hooks.json"),
    events: ANTIGRAVITY_EVENTS,
    without: (settings, hookFile) => {
      const mine = settings[ANTIGRAVITY_NAME];
      if (!mine || !JSON.stringify(mine).includes(JSON.stringify(hookFile).slice(1, -1))) return settings;
      const { [ANTIGRAVITY_NAME]: _, ...rest } = settings;
      return rest;
    },
    with: (settings, hookFile) => {
      // its hooks must answer in JSON; an empty object decides nothing, so its own permission checks still apply
      const handler = { type: "command", command: command(hookFile, "antigravity", "object"), timeout: 10 };
      const tools = [{ matcher: "*", hooks: [handler] }];
      return {
        ...settings,
        [ANTIGRAVITY_NAME]: {
          SessionStart: [handler],
          PreInvocation: [handler],
          PreToolUse: tools,
          PostToolUse: tools,
          Stop: [handler],
        },
      };
    },
    note: "Antigravity has no hook for a permission prompt or a final answer, so a watched session shows its calls and when it stops.",
  },
};

function main(argv: string[]): number {
  const [action, name = ""] = argv;
  const provider = HOOK_PROVIDERS[name];
  if (!["show", "install", "uninstall"].includes(action ?? "") || !provider) {
    console.error(`Usage: hooks show|install|uninstall ${Object.keys(HOOK_PROVIDERS).join("|")} [--settings <file>]`);
    return 2;
  }
  const at = argv.indexOf("--settings");
  const file = resolve(at >= 0 && argv[at + 1] ? (argv[at + 1] as string) : provider.file(process.env));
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
    console.log(JSON.stringify(provider.with({}, HOOK_FILE), null, 2));
    if (provider.note) console.log(provider.note);
    return 0;
  }
  const next = action === "install" ? provider.with(current, HOOK_FILE) : provider.without(current, HOOK_FILE);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.argus-tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, file);
  if (action === "uninstall") console.log(`Removed Argus's hooks from ${file}.`);
  else {
    console.log(`Added Argus's hooks for ${provider.events.length} events to ${file}. They report to ~/.argus/inbox.`);
    if (provider.note) console.log(provider.note);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exit(main(process.argv.slice(2)));
