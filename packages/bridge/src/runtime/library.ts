// Saved agents: specialists you add to a session. Stored as JSON in the Argus home folder (~/.argus by default).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentProfile } from "@argus/core";
import { z } from "zod";

const MODES = ["default", "acceptEdits", "plan", "auto", "dontAsk"] as const;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/** What an agent definition may contain, from the UI or the library file. */
export const ProfileFields = z.strictObject({
  name: z.string().trim().min(1).max(40),
  role: z.string().trim().max(120).default(""),
  instructions: z.string().max(8000).default(""),
  model: z
    .string()
    .regex(/^[\w.:[\]-]{1,100}$/)
    .optional(),
  permissionMode: z.enum(MODES).optional(),
  /** who runs it; the bridge checks it is one it knows before the agent starts */
  provider: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,30}$/)
    .optional(),
  effort: z.enum(EFFORTS).optional(),
  /** USD; 0 means no budget */
  budgetUsd: z.number().min(0).max(10_000).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default("#2f56e0"),
});
export type ProfileInput = z.input<typeof ProfileFields>;

export const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The editable fields of a profile, without its identity. */
export function fieldsOf(a: Partial<AgentProfile> & Record<string, unknown>): Record<string, unknown> {
  const { id: _id, libraryId: _lib, ...rest } = a;
  return rest;
}

/** A readable id from a name, unique among `taken`. */
export function slugId(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "agent";
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** Shipped specialists, so the library is useful on first run. */
export const SEED_AGENTS: AgentProfile[] = [
  { id: "claude", name: "Claude", role: "General assistant", instructions: "", color: "#2f56e0" },
  {
    id: "researcher",
    name: "Researcher",
    role: "Finds and reads primary sources",
    instructions:
      "You research questions on the web. Prefer primary sources (agencies, filings, datasets) over news write-ups, read them rather than relying on search snippets, and say where each fact came from. Flag where sources disagree.",
    color: "#0b7a83",
  },
  {
    id: "analyst",
    name: "Analyst",
    role: "Works the numbers",
    instructions:
      "You turn data into numbers people can check. Compute rather than estimate, show the inputs behind every figure, state units and periods, and call out assumptions.",
    color: "#6e4bd8",
  },
  {
    id: "reviewer",
    name: "Reviewer",
    role: "Checks claims and finds weak spots",
    instructions:
      "You review work for errors. Check each claim against its source, look for missing counter-evidence and arithmetic mistakes, and report problems plainly, most serious first.",
    color: "#c2410c",
  },
];

export class AgentLibrary {
  readonly file: string;
  private agents: AgentProfile[];

  constructor(file: string) {
    this.file = file;
    this.agents = this.read();
  }

  list(): AgentProfile[] {
    return this.agents.map((a) => ({ ...a }));
  }

  get(id: string): AgentProfile | undefined {
    const a = this.agents.find((x) => x.id === id);
    return a && { ...a };
  }

  create(input: ProfileInput): AgentProfile {
    const fields = ProfileFields.parse(input);
    const agent: AgentProfile = {
      id: slugId(
        fields.name,
        this.agents.map((a) => a.id),
      ),
      ...fields,
    };
    this.agents.push(agent);
    this.write();
    return { ...agent };
  }

  update(id: string, input: Partial<ProfileInput>): AgentProfile | undefined {
    const i = this.agents.findIndex((a) => a.id === id);
    const cur = this.agents[i];
    if (!cur) return undefined;
    const fields = ProfileFields.parse(fieldsOf({ ...cur, ...input }));
    const next: AgentProfile = { id, ...fields };
    this.agents[i] = next;
    this.write();
    return { ...next };
  }

  remove(id: string): boolean {
    const n = this.agents.length;
    this.agents = this.agents.filter((a) => a.id !== id);
    if (this.agents.length === n) return false;
    this.write();
    return true;
  }

  private read(): AgentProfile[] {
    if (!existsSync(this.file)) return SEED_AGENTS.map((a) => ({ ...a }));
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as { agents?: unknown[] };
      return (raw.agents ?? []).flatMap((a) => {
        const id = (a as { id?: unknown }).id;
        const parsed = ProfileFields.safeParse(fieldsOf(a as Record<string, unknown>));
        return typeof id === "string" && AGENT_ID.test(id) && parsed.success ? [{ id, ...parsed.data }] : [];
      });
    } catch {
      console.error(`agent library: could not read ${this.file}; starting from the built-in agents`);
      return SEED_AGENTS.map((a) => ({ ...a }));
    }
  }

  /** Writes atomically, so a crash mid-write never leaves a half-written library. */
  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, agents: this.agents }, null, 2)}\n`);
    renameSync(tmp, this.file);
  }
}
