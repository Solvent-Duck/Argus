#!/usr/bin/env node
// Makes a recorded session safe to commit as a fixture: replaces home and temp paths, and swaps the
// user's own integrations (plugins, MCP servers and connectors, skills, commands, agents) for a small
// generic set. The agent's messages are kept as they are; read the result before committing it.
//
//   node scripts/scrub-recording.ts runs/<id>.jsonl fixtures/sessions/<name>.jsonl

import { readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";

const [src, dest] = process.argv.slice(2);
if (!src || !dest) {
  console.error("usage: node scripts/scrub-recording.ts <in.jsonl> <out.jsonl>");
  process.exit(1);
}

const GENERIC = {
  plugins: [
    {
      name: "example-plugin",
      path: "~/.claude/plugins/example-plugin",
      source: "example-plugin@example",
      version: "1.0.0",
    },
  ],
  mcp_servers: [
    { name: "example-docs", status: "connected", source: "user" },
    { name: "claude.ai Example", status: "needs-auth", source: "claudeai" },
  ],
  skills: ["example-skill"],
  slash_commands: ["example-skill", "compact", "clear"],
  agents: ["general-purpose"],
};

const paths: [RegExp, string][] = [
  [new RegExp(escapeRe(homedir()), "g"), "~"],
  [new RegExp(escapeRe(tmpdir().replace(/\/$/, "")), "g"), "/tmp"],
  [/\/private\/tmp\/claude-\d+\/[^"\s]*?\/scratchpad/g, "/tmp/argus"],
  // slugged paths, as in ~/.claude/projects/<slug>
  [new RegExp(escapeRe(homedir().replace(/[^a-zA-Z0-9]/g, "-")), "g"), "-home"],
];

const out = readFileSync(src, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const ev = JSON.parse(line);
    if (ev.type === "system" && ev.subtype === "init") {
      Object.assign(ev, GENERIC);
      // MCP tool names reveal the user's servers and connectors
      if (Array.isArray(ev.tools))
        ev.tools = [...ev.tools.filter((t: string) => !t.startsWith("mcp__")), "mcp__example-docs__search"];
      delete ev.memory_paths;
      delete ev.messaging_socket_path;
    }
    if (ev.type === "system" && ev.subtype === "commands_changed")
      ev.commands = [{ name: "example-skill", description: "An example skill.", argumentHint: "" }];
    let s = JSON.stringify(ev);
    for (const [re, to] of paths) s = s.replace(re, to);
    return s;
  });
writeFileSync(dest, `${out.join("\n")}\n`);
console.log(`wrote ${dest} (${out.length} events)`);

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
