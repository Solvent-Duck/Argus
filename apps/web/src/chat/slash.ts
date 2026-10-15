// Slash commands for the composer's autocomplete: what the agent reports (skills, plugin commands, Claude Code's
// own), with Argus's `/setup` first. Plugin skills are namespaced (`argus:setup`) and also answer to their bare
// name, so `/setup` is what the user types.

import type { Capabilities } from "@argus/core";

export interface SlashCommand {
  /** what gets typed, without the slash */
  name: string;
  hint: string;
  skill: boolean;
}

const SETUP: SlashCommand = { name: "setup", hint: "Tailor how the canvas draws your tools", skill: true };

/** Claude Code commands that make no sense from Argus (they drive the terminal UI). */
const HIDDEN = new Set(["argus:setup", "clear", "exit", "help", "config", "login", "logout", "vim", "terminal-setup"]);

export function slashCommands(caps: Capabilities | null): SlashCommand[] {
  const out = new Map<string, SlashCommand>([[SETUP.name, SETUP]]);
  const skills = new Set(caps?.skills ?? []);
  for (const name of [...(caps?.skills ?? []), ...(caps?.commands ?? [])]) {
    if (HIDDEN.has(name) || out.has(name)) continue;
    out.set(name, { name, hint: skills.has(name) ? "skill" : "command", skill: skills.has(name) });
  }
  return [...out.values()];
}

/** The command being typed: text from a leading `/` up to the caret, or null. */
export function slashQuery(text: string, caret: number): string | null {
  const m = /^\/([\w:.-]*)$/.exec(text.slice(0, caret));
  return m ? (m[1] ?? "") : null;
}

/** Commands matching what was typed: name prefix first, then a match after a namespace. */
export function matchSlash(all: SlashCommand[], q: string): SlashCommand[] {
  const s = q.toLowerCase();
  const head = all.filter((c) => c.name.toLowerCase().startsWith(s));
  const tail = all.filter((c) => !head.includes(c) && c.name.toLowerCase().split(":").pop()?.startsWith(s));
  return [...head, ...tail].slice(0, 8);
}

/** A leading slash command in a sent message, for the chip on the user's message. */
export function leadingCommand(text: string): { name: string; rest: string } | null {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return m ? { name: m[1] ?? "", rest: m[2] ?? "" } : null;
}
