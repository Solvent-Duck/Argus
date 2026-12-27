#!/usr/bin/env node
// Installs and removes the hooks that report a provider's sessions to Argus.
//
//   npm run hooks -- show <provider>                print what would be added, change nothing
//   npm run hooks -- install <provider>             add Argus's hooks to the provider's hook file
//   npm run hooks -- uninstall <provider>           take them out again
//   --settings <file>                               another settings file
//   --project <folder>                              a project's own hooks, with its own copy of the hook, for
//                                                   sandboxes that have only the project (claude and cursor)
//
// Providers: claude (~/.claude/settings.json), codex (~/.codex/hooks.json), cursor (~/.cursor/hooks.json) and
// antigravity (~/.gemini/config/hooks.json). Only Argus's own entries are touched: they are recognised by the path
// of the hook command they run. Every hook only reports, except the permission hook of Claude Code and of Codex,
// which also passes on what you answer in Argus.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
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
  statusMessage?: string;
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

const claudeHooks = grouped("claude", CLAUDE_EVENTS, { async: true, timeout: 10 });
const codexHooks = grouped("codex", CODEX_EVENTS, { timeout: 10 });

/** How long a permission hook may wait for an answer from Argus, in seconds: a day. */
const ANSWER_S = 86_400;
/** The same settings with Argus's permission hook, the last in its list, replaced by one that waits for an answer. */
function answering(settings: Json, handler: Handler): Json {
  const hooks = settings.hooks as Record<string, Group[]>;
  hooks.PermissionRequest = [...(hooks.PermissionRequest ?? []).slice(0, -1), { hooks: [handler] }];
  return settings;
}

export const HOOK_PROVIDERS: Record<string, HookProvider> = {
  claude: {
    file: () => join(homedir(), ".claude", "settings.json"),
    events: CLAUDE_EVENTS,
    // in the background, so it never holds up a tool call
    ...claudeHooks,
    with: (settings, hookFile) => {
      const next = claudeHooks.with(settings, hookFile);
      // a project's copy runs where nobody can answer it from here
      if (hookFile.endsWith(PROJECT_HOOK)) return next;
      // a hook in the background cannot answer. This one waits beside the terminal's own prompt
      return answering(next, { type: "command", command: command(hookFile, "claude", "answer"), timeout: ANSWER_S });
    },
    note: "What Claude Code asks permission for can be answered in its terminal or in Argus, whichever comes first. Sessions already open keep the hooks they started with.",
  },
  codex: {
    file: (env) => join(env.CODEX_HOME || join(homedir(), ".codex"), "hooks.json"),
    events: CODEX_EVENTS,
    ...codexHooks,
    // Codex holds its own prompt back while this one waits, and shows the message meanwhile
    with: (settings, hookFile) =>
      answering(codexHooks.with(settings, hookFile), {
        type: "command",
        command: command(hookFile, "codex", "answer"),
        timeout: ANSWER_S,
        statusMessage: "Answer in Argus, or press any key to answer here",
      }),
    note: "Codex skips new hooks until you trust them: open Codex and run /hooks once. While Argus is on your screen, what Codex asks permission for waits there first; press any key in Codex's terminal to be asked there instead.",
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

// ---------- a project's own copy ----------

/** Where a project keeps its copy of the hook, and its hook settings for each provider that reads them from it. */
export const PROJECT_HOOK = ".argus/hook.mjs";
const PROJECT: Record<string, { file: string; hookFile: string }> = {
  // Claude Code runs a project's hooks with the project's folder in CLAUDE_PROJECT_DIR
  claude: { file: ".claude/settings.json", hookFile: `$CLAUDE_PROJECT_DIR/${PROJECT_HOOK}` },
  // Cursor runs a project's hooks from the project's folder
  cursor: { file: ".cursor/hooks.json", hookFile: PROJECT_HOOK },
};

/**
 * The hook as a project carries it: plain JavaScript, so it runs on whatever Node a sandbox has, with
 * `PROJECT_COPY` set, so it reports only where the environment sends it.
 */
export function projectHookSource(source = readFileSync(HOOK_FILE, "utf8")): string {
  const flag = "const PROJECT_COPY = false;";
  if (!source.includes(flag))
    throw new Error("hook.ts no longer has the PROJECT_COPY line the project copy is made from.");
  // stripping types is marked experimental, and says so on stderr every time; the output is checked by the tests
  const warn = process.emitWarning;
  process.emitWarning = () => {};
  try {
    return stripTypeScriptTypes(source.replace(flag, "const PROJECT_COPY = true;"));
  } finally {
    process.emitWarning = warn;
  }
}

function readJson(file: string): Json | null {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Json;
  } catch {
    console.error(`${file} is not valid JSON; fix it first, nothing was changed.`);
    return null;
  }
}
function writeJson(file: string, value: Json): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.argus-tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Installs, removes or shows a provider's hooks in a project folder, with the project's own copy of the hook. */
function project(action: string, name: string, dir: string): number {
  const at = PROJECT[name];
  const provider = HOOK_PROVIDERS[name];
  if (!at || !provider) {
    console.error(`A project can carry hooks for: ${Object.keys(PROJECT).join(", ")}.`);
    return 2;
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    console.error(`There is no folder at ${dir}.`);
    return 1;
  }
  const file = join(dir, at.file);
  const copy = join(dir, PROJECT_HOOK);
  const current = readJson(file);
  if (!current) return 1;
  if (action === "show") {
    console.log(`Would write ${copy} (the hook, as plain JavaScript) and add to ${file}:`);
    console.log(JSON.stringify(provider.with({}, at.hookFile), null, 2));
    return 0;
  }
  if (action === "uninstall") {
    const next = provider.without(current, at.hookFile);
    // a file left holding nothing of anyone's (at most Cursor's version number) goes too
    if (Object.keys(next).some((k) => k !== "version")) writeJson(file, next);
    else rmSync(file, { force: true });
    // the copy goes once no provider's settings in the project use it
    const used = Object.values(PROJECT).some((p) => {
      const f = join(dir, p.file);
      return existsSync(f) && readFileSync(f, "utf8").includes(PROJECT_HOOK);
    });
    if (!used) rmSync(copy, { force: true });
    console.log(`Removed Argus's hooks from ${file}${used ? "" : ` and ${copy}`}.`);
    return 0;
  }
  mkdirSync(dirname(copy), { recursive: true });
  writeFileSync(copy, projectHookSource());
  writeJson(file, provider.with(current, at.hookFile));
  console.log(
    [
      `Added Argus's hooks for ${provider.events.length} events to ${file}, and the hook itself as ${copy}.`,
      "Commit both. They do nothing until a session's environment has ARGUS_URL (the relay's address), ARGUS_TOKEN",
      "(its write token) and ARGUS_SHARE (this repository, as owner/name): set those in the cloud environment's",
      "settings, not in the project, and allow the relay's address there if the environment limits network access.",
    ].join("\n"),
  );
  return 0;
}

function main(argv: string[]): number {
  const [action, name = ""] = argv;
  const provider = HOOK_PROVIDERS[name];
  const usage = `Usage: hooks show|install|uninstall ${Object.keys(HOOK_PROVIDERS).join("|")} [--settings <file> | --project <folder>]`;
  if (!["show", "install", "uninstall"].includes(action ?? "") || !provider) {
    console.error(usage);
    return 2;
  }
  const inProject = argv.indexOf("--project");
  if (inProject >= 0) {
    if (!argv[inProject + 1]) {
      console.error(usage);
      return 2;
    }
    return project(action as string, name, resolve(argv[inProject + 1] as string));
  }
  const at = argv.indexOf("--settings");
  const file = resolve(at >= 0 && argv[at + 1] ? (argv[at + 1] as string) : provider.file(process.env));
  const current = readJson(file);
  if (!current) return 1;
  if (action === "show") {
    console.log(`Would add to ${file}:`);
    console.log(JSON.stringify(provider.with({}, HOOK_FILE), null, 2));
    if (provider.note) console.log(provider.note);
    return 0;
  }
  writeJson(file, action === "install" ? provider.with(current, HOOK_FILE) : provider.without(current, HOOK_FILE));
  if (action === "uninstall") console.log(`Removed Argus's hooks from ${file}.`);
  else {
    console.log(`Added Argus's hooks for ${provider.events.length} events to ${file}. They report to ~/.argus/inbox.`);
    if (provider.note) console.log(provider.note);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exit(main(process.argv.slice(2)));
