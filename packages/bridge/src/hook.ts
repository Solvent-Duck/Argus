#!/usr/bin/env node
// `argus hook <provider>`: what an agent's hooks run. Reads the hook's JSON from stdin and appends it, untouched,
// as one line to today's inbox file for the bridge to read. It imports nothing but Node, prints nothing (a hook's
// output can reach the agent), and always exits 0: watching must never slow, change or fail the agent's work.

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

try {
  const provider = process.argv[2] ?? "";
  if (/^[a-z][a-z0-9-]{0,30}$/.test(provider)) {
    let raw = "";
    for await (const chunk of process.stdin) raw += chunk;
    const payload: unknown = JSON.parse(raw);
    if (payload && typeof payload === "object") {
      const env = process.env;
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
        {
          mode: 0o600,
        },
      );
    }
  }
} catch {
  // a hook that cannot report stays silent
}
process.exit(0);
