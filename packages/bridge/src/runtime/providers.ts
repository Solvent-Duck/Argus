// Who an agent in Argus can run as. Claude runs on the Agent SDK. Every other provider is an ACP agent: a command
// that starts it speaking the Agent Client Protocol on stdin and stdout (`acp.ts`). Cursor's, Codex's (through its
// adapter, `codex-acp`) and Google Antigravity's are built in; others are added, or a built-in one changed, in
// `~/.argus/acp.json`:
//
//   { "gemini": { "name": "Gemini CLI", "command": ["gemini", "--experimental-acp"] } }
//
// The command comes from that file, never from the page: an agent profile only names a provider.

import { existsSync, readFileSync } from "node:fs";
import { type AcpExtras, acpRuntime } from "./acp.ts";
import type { Runtime } from "./types.ts";

export interface Provider {
  id: string;
  name: string;
}
interface AcpProvider extends Provider, AcpExtras {
  command: string[];
}

/** The default: Claude, on the Agent SDK (or the fake runtime). */
export const CLAUDE: Provider = { id: "claude", name: "Claude" };

const BUILT_IN: AcpProvider[] = [
  { id: "cursor", name: "Cursor", command: ["cursor-agent", "acp"], signIn: "cursor-agent login" },
  {
    id: "codex",
    name: "Codex",
    command: ["codex-acp"],
    signIn: "codex login",
    // left alone it starts in "agent", which edits without asking; its "read-only" asks first, as Argus's default says
    modes: {
      default: "read-only",
      plan: "read-only",
      dontAsk: "read-only",
      acceptEdits: "workspace-write",
      auto: "agent",
    },
  },
  {
    id: "antigravity",
    name: "Antigravity",
    command: ["agy", "acp"],
    signIn: "agy login",
    // likewise: where the account has "auto", agy starts in it (from its docs; not yet tried signed in)
    modes: { default: "default", plan: "plan", dontAsk: "default", acceptEdits: "accept-edits", auto: "auto" },
  },
];
const ID = /^[a-z][a-z0-9-]{0,30}$/;

/** The ACP providers: the built-in ones, then the user's file, which wins by id. Bad entries are skipped. */
export function loadAcpProviders(file: string): AcpProvider[] {
  const all = new Map(BUILT_IN.map((p) => [p.id, p]));
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, { name?: unknown; command?: unknown }>;
      for (const [id, v] of Object.entries(raw)) {
        const command = Array.isArray(v?.command) ? v.command.filter((c): c is string => typeof c === "string") : [];
        if (!ID.test(id) || id === CLAUDE.id || !command.length) continue;
        const { signIn, modes } = all.get(id) ?? {};
        all.set(id, {
          id,
          name: typeof v.name === "string" && v.name ? v.name : id,
          command,
          ...(signIn ? { signIn } : {}),
          ...(modes ? { modes } : {}),
        });
      }
    } catch (err) {
      console.warn(`Could not read ${file}: ${(err as Error).message}`);
    }
  }
  return [...all.values()];
}

export class Providers {
  private acp: AcpProvider[];
  private runtimes = new Map<string, Runtime>();

  constructor(file: string | null) {
    // no file: a fake bridge, where every agent replays a recording whatever its provider
    this.acp = file ? loadAcpProviders(file) : [];
  }

  list(): Provider[] {
    return [CLAUDE, ...this.acp.map(({ id, name }) => ({ id, name }))];
  }

  has(id: string): boolean {
    return id === CLAUDE.id || this.acp.some((p) => p.id === id);
  }

  /** The runtime for a provider other than Claude; undefined for Claude, which uses the bridge's own. */
  runtime(id: string | undefined): Runtime | undefined {
    const p = this.acp.find((x) => x.id === id);
    if (!p) return undefined;
    let r = this.runtimes.get(p.id);
    if (!r) {
      r = acpRuntime(p.name, p.command, p);
      this.runtimes.set(p.id, r);
    }
    return r;
  }
}
