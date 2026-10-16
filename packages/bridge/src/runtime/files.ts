// Who read and wrote which file in a workspace's shared folder, from the event stream, so one agent cannot
// silently overwrite another's change: a write is refused when another agent wrote the file after this agent last
// read (or wrote) it. Only `Read`, `Edit`, `MultiEdit` and `Write` count; shell commands that touch files are
// invisible to it. It guards against stale overwrites, not concurrent ones: it is not a lock.

import { isAbsolute, relative, resolve } from "node:path";
import type { AgentEvent, ContentBlock } from "@argus/core";

const READS = new Set(["Read"]);
const WRITES = new Set(["Edit", "MultiEdit", "Write"]);

export interface StaleWrite {
  /** path relative to the work folder */
  file: string;
  /** the agent that changed it */
  other: string;
  message: string;
}

export class FileRegistry {
  private cwd: string;
  /** calls waiting for their result: tool_use id -> who, what and which file */
  private pending = new Map<string, { agent: string; write: boolean; path: string }>();
  /** last successful write per file */
  private lastWrite = new Map<string, { agent: string; seq: number }>();
  /** last time each agent read or wrote each file: `agent\0path` -> seq */
  private lastSeen = new Map<string, number>();
  private seq = 0;

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  private key(p: unknown): string | null {
    if (typeof p !== "string" || !p) return null;
    return resolve(this.cwd, p);
  }

  /** Follows the stream: a read or write counts once its result comes back without an error. */
  observe(ev: AgentEvent): void {
    const agent = ev.agent;
    if (!agent) return;
    const blocks = (ev as { message?: { content?: unknown } }).message?.content;
    if (!Array.isArray(blocks)) return;
    for (const b of blocks as ContentBlock[]) {
      if (b.type === "tool_use" && ev.type === "assistant") {
        const name = String(b.name);
        if (!READS.has(name) && !WRITES.has(name)) continue;
        const path = this.key((b.input as { file_path?: unknown } | undefined)?.file_path);
        if (path) this.pending.set(String(b.id), { agent, write: WRITES.has(name), path });
      } else if (b.type === "tool_result") {
        const call = this.pending.get(String(b.tool_use_id));
        if (!call) continue;
        this.pending.delete(String(b.tool_use_id));
        if (b.is_error) continue;
        const seq = ++this.seq;
        this.lastSeen.set(`${call.agent}\0${call.path}`, seq);
        if (call.write) this.lastWrite.set(call.path, { agent: call.agent, seq });
      }
    }
  }

  /** Whether `agent` may make this call: null, or why a write would overwrite someone else's change. */
  check(agent: string, tool: string, input: unknown, names: (id: string) => string = (id) => id): StaleWrite | null {
    if (!WRITES.has(tool)) return null;
    const path = this.key((input as { file_path?: unknown } | undefined)?.file_path);
    if (!path) return null;
    const w = this.lastWrite.get(path);
    if (!w || w.agent === agent) return null;
    if ((this.lastSeen.get(`${agent}\0${path}`) ?? 0) > w.seq) return null;
    const rel = relative(this.cwd, path);
    const file = rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
    const other = names(w.agent);
    return {
      file,
      other: w.agent,
      message: `Not written: ${other} changed ${file} after you last read it, so this would overwrite their work. Read it again, then make your change on top of theirs.`,
    };
  }
}
