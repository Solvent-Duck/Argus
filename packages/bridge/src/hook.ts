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

import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Long strings (a file a tool read, a command's output) are cut: the inbox is for watching, not for keeping. */
const MAX_STRING = 16_000;

function clip(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return v.length > MAX_STRING ? `${v.slice(0, MAX_STRING)}… [${v.length} characters]` : v;
  if (!v || typeof v !== "object" || depth > 12) return v;
  if (Array.isArray(v)) return v.map((x) => clip(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clip(x, depth + 1)]));
}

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
      const dir = env.ARGUS_INBOX || join(env.ARGUS_HOME || join(homedir(), ".argus"), "inbox");
      // prompts and tool output pass through here: the folder and its files are the user's alone
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const line = {
        provider,
        t: Date.now(),
        ...(env.ARGUS_TASK ? { task: env.ARGUS_TASK } : {}),
        ...(env.ARGUS_PARENT ? { parent: env.ARGUS_PARENT } : {}),
        payload: clip(payload),
      };
      // one append per event, so lines from agents writing at once never interleave
      appendFileSync(
        join(dir, `${provider}-${new Date().toISOString().slice(0, 10)}.jsonl`),
        `${JSON.stringify(line)}\n`,
        { mode: 0o600 },
      );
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
