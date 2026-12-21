#!/usr/bin/env node
// `argus hook <provider> [reply]`: what an agent's hooks run. Reads the hook's JSON from stdin and appends it,
// untouched, as one line to today's inbox file for the bridge to read. It imports nothing but Node and always exits
// 0: watching must never slow, change or fail the agent's work.
//
// A hook's output can reach the agent, so it prints nothing, except where a provider reads silence as an answer:
// `continue` (Cursor's prompt hook, which holds the prompt back without it) and `object` (Antigravity, whose hooks
// must answer in JSON; an empty object decides nothing). Neither approves or denies anything.
//
// It also tells the agents this session goes on to start who started them. When a session starts, the hook puts
// `ARGUS_PARENT=<this session>` into the environment the provider gives the session's commands: Claude Code reads it
// from the file named by `CLAUDE_ENV_FILE`, and Cursor takes it from the reply (`session-env`). An agent launched
// from there inherits it, its own hook reports it, and the fleet draws the two as parent and child. Codex and
// Antigravity have no such way in, so their children are linked only if whoever launches them sets `ARGUS_PARENT`.
//
// On a machine other than the bridge's, it reports over HTTP instead of to a file: given a URL and a token
// (`ARGUS_URL` and `ARGUS_TOKEN`, or `{"url", "token"}` in `~/.argus/remote.json`), it posts the same line to the
// bridge's ingest listener, with this machine's name and the repository and branch of the folder the agent is in,
// which the bridge cannot look up for itself. A report that does not get through is dropped: the agent goes on.
//
// A copy of this file can also live in a project (`npm run hooks -- install <provider> --project <dir>`), for
// sandboxes that have the project and nothing else, such as a cloud session. The copy is the same code with
// `PROJECT_COPY` set. It is committed, so it runs for everyone who opens the project, and it reports only where it
// is certainly meant to: when `ARGUS_URL` and `ARGUS_TOKEN` are in the environment, and not on a machine that has
// Argus's own inbox, whose own hook already reports. Everywhere else it does nothing.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, join } from "node:path";

/** Long strings (a file a tool read, a command's output) are cut: the inbox is for watching, not for keeping. */
const MAX_STRING = 16_000;

function clip(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return v.length > MAX_STRING ? `${v.slice(0, MAX_STRING)}… [${v.length} characters]` : v;
  if (!v || typeof v !== "object" || depth > 12) return v;
  if (Array.isArray(v)) return v.map((x) => clip(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clip(x, depth + 1)]));
}

/** Set in the copy that is installed into a project. The line is rewritten by the installer: keep it as it is. */
const PROJECT_COPY = false;

const env = process.env;
const provider = process.argv[2] ?? "";
const mode = process.argv[3] ?? "";
let payload: Record<string, unknown> | null = null;

/**
 * This session's id in Argus: the session Argus itself is hosting (`ARGUS_SESSION`), else the provider's own id
 * the way core's `hookSession` writes it.
 */
function self(p: Record<string, unknown>): string {
  if (env.ARGUS_HOSTED && env.ARGUS_SESSION) return env.ARGUS_SESSION;
  const id = [p.session_id, p.rootConversationId, p.conversation_id, p.conversationId].find(
    (v) => typeof v === "string" && v,
  );
  return id ? `${provider}-${String(id).replace(/[^\w.-]/g, "_")}`.slice(0, 120) : "";
}
/** Where to report when the bridge is on another machine, if this machine has been told. */
function remote(): { url: string; token: string } | null {
  if (env.ARGUS_URL && env.ARGUS_TOKEN) return { url: env.ARGUS_URL, token: env.ARGUS_TOKEN };
  // a project's copy goes only where the environment sends it, never by a file on whoever's machine it runs on
  if (PROJECT_COPY) return null;
  try {
    const file = join(env.ARGUS_HOME || join(homedir(), ".argus"), "remote.json");
    const v = JSON.parse(readFileSync(file, "utf8")) as { url?: unknown; token?: unknown };
    return typeof v.url === "string" && typeof v.token === "string" && v.url && v.token
      ? { url: v.url, token: v.token }
      : null;
  } catch {
    return null;
  }
}

/** The repository a folder belongs to (a worktree's is its main checkout's) and its branch, as the bridge would find. */
function where(cwd: string): { repo?: string; branch?: string } {
  try {
    const [common = "", branch = ""] = execFileSync(
      "git",
      ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir", "--abbrev-ref", "HEAD"],
      { encoding: "utf8", timeout: 1500, stdio: ["ignore", "pipe", "ignore"] },
    )
      .trim()
      .split("\n");
    if (!common) return {};
    return {
      repo: basename(common) === ".git" ? dirname(common) : common,
      ...(branch && branch !== "HEAD" ? { branch } : {}),
    };
  } catch {
    return {};
  }
}

/** The environment this session's commands should run with: it is their parent, and they are not hosted by Argus. */
const forChildren = (id: string) => ({ ARGUS_PARENT: id, ARGUS_HOSTED: "" });

try {
  if (/^[a-z][a-z0-9-]{0,30}$/.test(provider)) {
    let raw = "";
    for await (const chunk of process.stdin) raw += chunk;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") payload = parsed as Record<string, unknown>;
  }
  if (payload) {
    // Claude Code: a file the session's shell commands are run with
    const id = self(payload);
    if (id && payload.hook_event_name === "SessionStart" && env.CLAUDE_ENV_FILE)
      appendFileSync(
        env.CLAUDE_ENV_FILE,
        Object.entries(forChildren(id))
          .map(([k, v]) => `export ${k}='${v.replace(/'/g, "")}'\n`)
          .join(""),
      );
    // a session Argus started is already on its canvas: reporting it again would show it twice
    if (!env.ARGUS_HOSTED) {
      const line = {
        provider,
        t: Date.now(),
        ...(env.ARGUS_TASK ? { task: env.ARGUS_TASK } : {}),
        ...(env.ARGUS_PARENT ? { parent: env.ARGUS_PARENT } : {}),
        payload: clip(payload),
      };
      const to = remote();
      const inbox = env.ARGUS_INBOX || join(env.ARGUS_HOME || join(homedir(), ".argus"), "inbox");
      if (PROJECT_COPY && (!to || existsSync(inbox))) {
        // a project's copy with nowhere to report, or on a machine whose own hook reports already: nothing to do
      } else if (to) {
        // the bridge is elsewhere: send the line, with what only this machine knows about where the agent is
        const roots = [payload.cwd, payload.workspace_roots, payload.workspacePaths].flat();
        const cwd = roots.find((v): v is string => typeof v === "string" && !!v) ?? "";
        await fetch(`${to.url.replace(/\/+$/, "")}/ingest`, {
          method: "POST",
          headers: { authorization: `Bearer ${to.token}`, "content-type": "application/x-ndjson" },
          body: `${JSON.stringify({ ...line, host: hostname(), ...(cwd ? where(cwd) : {}) })}\n`,
          signal: AbortSignal.timeout(3000),
        });
      } else {
        // prompts and tool output pass through here: the folder and its files are the user's alone
        mkdirSync(inbox, { recursive: true, mode: 0o700 });
        // one append per event, so lines from agents writing at once never interleave
        appendFileSync(
          join(inbox, `${provider}-${new Date().toISOString().slice(0, 10)}.jsonl`),
          `${JSON.stringify(line)}\n`,
          { mode: 0o600 },
        );
      }
    }
  }
} catch {
  // a hook that cannot report stays silent
}

const REPLY: Record<string, string> = { continue: '{"continue":true}', object: "{}" };
let reply = REPLY[mode] ?? "";
// Cursor: a session-start hook's reply can set the session's environment
if (mode === "session-env") {
  const id = payload ? self(payload) : "";
  reply = id ? JSON.stringify({ env: forChildren(id) }) : "";
}
if (reply) process.stdout.write(reply);
// set, not called: stdout must drain first when it is a pipe
process.exitCode = 0;
