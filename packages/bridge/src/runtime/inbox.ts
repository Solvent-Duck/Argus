// Sessions started outside Argus. Their hooks append lines to the inbox folder (`hook.ts`); this reads the new
// lines, turns them into events (core `ingest.ts`) and keeps one recording per session in the runs folder, like a
// session Argus ran. A watched session can only be watched, but for one
// thing: a request its hook holds open can be answered. For a session on this machine that is a file
// (`<asks>/<id>.json`, see `hook.ts`), and the answer is left beside it; one on another machine waits at the ingest
// listener or the relay (`FarAsks`), and its answer goes there.
//
// The inbox is read by polling from a saved offset per file, so lines written while the bridge was down are picked
// up when it starts, and a restart never records a line twice.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  type AgentEvent,
  type ArgusHeader,
  askOver,
  type ControlResponse,
  hookSession,
  type IngestState,
  ingestHook,
  parseHookLine,
  parseJsonl,
  resumeIngest,
  type SessionSummary,
} from "@argus/core";
import { summarize } from "./sessions.ts";

/** A watched session held in memory while it reports: its events so far, and who is following along. */
export interface WatchedSession {
  id: string;
  events: AgentEvent[];
  onEvent(fn: (ev: AgentEvent) => void): () => void;
}

interface Live extends WatchedSession {
  ingest: IngestState;
  file: string;
  /** epoch ms of the session's first event; `_t` counts from it */
  start: number;
  seq: number;
  cwd: string;
  branch: string;
  /** it runs on another machine: where it is comes from its lines, never from this machine's folders */
  remote: boolean;
  /** when its last line arrived (wall clock), and the summary made from the events up to `summarySeq` */
  touched: number;
  summary: SessionSummary | null;
  summarySeq: number;
  listeners: Set<(ev: AgentEvent) => void>;
}

export interface GitIdentity {
  repo?: string;
  branch?: string;
}

/** The repository a folder belongs to (a worktree's is its main checkout's) and the branch it is on. */
export function gitIdentity(cwd: string): GitIdentity {
  try {
    const [common = "", branch = ""] = execFileSync(
      "git",
      ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir", "--abbrev-ref", "HEAD"],
      { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] },
    )
      .trim()
      .split("\n");
    if (!common) return {};
    return {
      repo: basename(common) === ".git" ? dirname(common) : common,
      // a detached HEAD has no branch to group by
      ...(branch && branch !== "HEAD" ? { branch } : {}),
    };
  } catch {
    return {}; // not a repository, or the folder is gone
  }
}

/** Whether a recording is of a session that was only watched (reported by hooks). */
export const isWatched = (events: readonly AgentEvent[]): boolean =>
  (events.find((e) => e.type === "argus" && e.subtype === "header") as ArgusHeader | undefined)?.runtime === "hook";

export interface InboxOptions {
  /** where `argus hook` writes */
  dir: string;
  runsDir: string;
  /** called when any watched session changed */
  onChange?: () => void;
  git?: (cwd: string) => GitIdentity;
}

/** Whether a request on another machine is still waited on; "unknown" when nothing has been heard of it. */
export type AskState = "open" | "over" | "unknown";

/** Somewhere the hooks of other machines wait for their answers. */
export interface FarAsks {
  state(ask: string): AskState;
  /** False when the hook no longer waits for it. */
  answer(ask: string, response: ControlResponse): Promise<boolean>;
}

/** The most read from one inbox file in one poll. */
const READ_MAX = 8 * 1024 * 1024;
/** A session with no line for this long leaves memory; its recording stays, and a new line brings it back. */
const EVICT_MS = 60 * 60_000;
/** How long a hook gets to take its answer; it looks four times a second. */
const TAKE_MS = 2000;
/** How long a request on another machine may go unheard of before it is taken for over: a relay that has just been
 * restarted hears of it again only when its hook next asks. */
const UNHEARD_MS = 45_000;
/** Someone has Argus in front of them if the page said so this lately (`hook.ts` goes by the same). */
export const WATCHING_MS = 25_000;

export class Inbox {
  private sessions = new Map<string, Live>();
  /** how far into each inbox file has been read, saved beside them */
  private offsets: Record<string, number> = {};
  private timer: ReturnType<typeof setInterval> | null = null;
  private opts: InboxOptions;
  private git: (cwd: string) => GitIdentity;
  private far: FarAsks[] = [];
  /** the requests on other machines, and when each was last heard of */
  private heard = new Map<string, number>();
  private watchedAt = 0;

  constructor(opts: InboxOptions) {
    this.opts = opts;
    this.git = opts.git ?? gitIdentity;
    try {
      this.offsets = JSON.parse(readFileSync(this.offsetFile, "utf8")) as Record<string, number>;
    } catch {
      this.offsets = {};
    }
  }

  private get offsetFile(): string {
    return join(this.opts.dir, "offsets.json");
  }

  /** Adds a place the hooks of other machines wait at. */
  reach(far: FarAsks): void {
    this.far.push(far);
  }

  /**
   * A page is in front of someone. A hook that would hold up its own terminal (Codex's) waits for an answer from
   * here only while that is so, and looks at this file for it.
   */
  watched(): void {
    this.watchedAt = Date.now();
    mkdirSync(this.asks, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.asks, "watching"), "", { mode: 0o600 });
  }

  watching(): boolean {
    return Date.now() - this.watchedAt < WATCHING_MS;
  }

  start(everyMs = 500): void {
    this.poll();
    this.timer = setInterval(() => this.poll(), everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** A watched session, from memory or from its recording, to follow as it reports. */
  get(id: string): WatchedSession | undefined {
    const known = this.sessions.get(id);
    if (known) return known;
    if (!/^[\w.-]+$/.test(id) || id.includes("..")) return undefined;
    const file = join(this.opts.runsDir, `${id}.jsonl`);
    if (!existsSync(file)) return undefined;
    const s = this.session(id, Date.now());
    if (isWatched(s.events)) return s;
    this.sessions.delete(id); // a session Argus ran: not ours to serve
    return undefined;
  }

  /** Drops a session from memory, when its recording is deleted. */
  forget(id: string): void {
    this.sessions.delete(id);
  }

  /** Summaries of the sessions in memory, made from their events rather than their files. */
  summaries(): Map<string, SessionSummary> {
    const out = new Map<string, SessionSummary>();
    for (const s of this.sessions.values()) {
      if (s.summarySeq !== s.seq) {
        s.summary = summarize(s.id, s.events, s.touched);
        s.summarySeq = s.seq;
      }
      if (s.summary) out.set(s.id, s.summary);
    }
    return out;
  }

  /** Reads whatever the hooks wrote since the last poll. */
  poll(now = Date.now()): void {
    let names: string[];
    try {
      names = readdirSync(this.opts.dir)
        .filter((f) => f.endsWith(".jsonl"))
        .sort();
    } catch {
      return; // no hook has run yet
    }
    let moved = false;
    let changed = false;
    const today = new Date(now).toISOString().slice(0, 10);
    for (const name of names) {
      const file = join(this.opts.dir, name);
      let size: number;
      try {
        size = statSync(file).size;
      } catch {
        continue;
      }
      let from = this.offsets[name] ?? 0;
      if (from > size) from = 0; // the file was replaced
      if (size > from) {
        // a long absence is caught up a piece at a time, not in one allocation
        const buf = Buffer.alloc(Math.min(size - from, READ_MAX));
        const fd = openSync(file, "r");
        try {
          readSync(fd, buf, 0, buf.length, from);
        } finally {
          closeSync(fd);
        }
        // only whole lines: a line still being written is read next time
        const end = buf.lastIndexOf(0x0a);
        if (end >= 0) {
          for (const text of buf.subarray(0, end).toString("utf8").split("\n")) {
            if (text.trim()) changed = this.take(text, now) || changed;
          }
          this.offsets[name] = from + end + 1;
          moved = true;
        } else if (buf.length === READ_MAX) {
          // one line longer than a whole read cannot be a hook call: step over it
          this.offsets[name] = from + buf.length;
          moved = true;
        }
      }
      // a finished day's file, read to the end, has nothing left to give
      const day = /-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)?.[1];
      if (day && day < today && (this.offsets[name] ?? 0) >= size) {
        rmSync(file, { force: true });
        delete this.offsets[name];
        moved = true;
      }
    }
    if (moved) this.saveOffsets();
    for (const [id, s] of this.sessions) {
      for (const ask of s.ingest.asks)
        if (!this.holds(ask, s)) {
          this.heard.delete(ask);
          this.add(s, askOver(ask, s.ingest), now, now);
          changed = true;
        }
      if (now - s.touched > EVICT_MS && !s.listeners.size && !s.ingest.asks.length) this.sessions.delete(id);
    }
    if (changed) this.opts.onChange?.();
  }

  /** Whether a request still has its hook waiting behind it. */
  private holds(ask: string, s: Live): boolean {
    // the process in its name is on that machine, not on this one
    if (s.remote || this.heard.has(ask)) {
      const states = this.far.map((f) => f.state(ask));
      if (!this.heard.has(ask) || states.includes("open")) this.heard.set(ask, Date.now());
      if (states.includes("open")) return true;
      return !states.includes("over") && Date.now() - (this.heard.get(ask) ?? 0) < UNHEARD_MS;
    }
    const file = join(this.asks, `${ask}.json`);
    if (!existsSync(file)) return false;
    try {
      process.kill(Number(ask.split("-")[1]), 0);
      return true;
    } catch {
      rmSync(file, { force: true }); // it was stopped: refused in the terminal, or the session was
      return false;
    }
  }

  private get asks(): string {
    return join(dirname(this.opts.dir), "asks");
  }

  /** Answers a request of a watched session. False when its hook no longer waits for one. */
  async answer(id: string, ask: string, response: ControlResponse): Promise<boolean> {
    const s = this.get(id) && this.sessions.get(id);
    if (!s?.ingest.asks.includes(ask) || !this.holds(ask, s)) return false;
    if (this.heard.has(ask)) {
      const at = this.far.find((f) => f.state(ask) === "open");
      const took = !!at && (await at.answer(ask, response));
      this.poll();
      return took;
    }
    const file = join(this.asks, `${ask}.answer`);
    // whole or not at all, and never over one that is already there
    const tmp = `${file}.${randomUUID()}`;
    writeFileSync(tmp, JSON.stringify(response), { mode: 0o600 });
    try {
      linkSync(tmp, file);
    } catch {
      return false;
    } finally {
      rmSync(tmp, { force: true });
    }
    for (const until = Date.now() + TAKE_MS; Date.now() < until; ) {
      await new Promise((r) => setTimeout(r, 50));
      if (!existsSync(file)) {
        this.poll();
        return true;
      }
    }
    rmSync(file, { force: true });
    return false;
  }

  private saveOffsets(): void {
    try {
      const tmp = `${this.offsetFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.offsets));
      renameSync(tmp, this.offsetFile);
    } catch {
      // the next poll saves again
    }
  }

  /** Folds one hook line into its session. Returns whether it added any event. */
  private take(text: string, now: number): boolean {
    const line = parseHookLine(text);
    const id = line && hookSession(line);
    if (!line || !id) return false;
    const s = this.session(id, line.t);
    if (line.ask && line.host) this.heard.set(line.ask, now);
    const events = ingestHook(line, s.ingest);
    if (!events.length) return false;
    const out: AgentEvent[] = [];
    for (const ev of events) {
      let e = ev;
      if (e.type === "argus" && e.subtype === "header") {
        s.cwd = (e as ArgusHeader).cwd ?? "";
        if (line.host) {
          // from another machine: its hook already said the repository and branch, and its folder is not here
          s.remote = true;
          s.branch = line.branch ?? "";
        } else {
          // which repository and branch the session is in: a local hook says only where it runs
          const at = s.cwd ? this.git(s.cwd) : {};
          s.branch = at.branch ?? "";
          e = { ...e, ...at } as AgentEvent;
        }
      }
      out.push(e);
      // a turn's end is when a branch switch made during it shows up
      if (e.type === "result" && (s.remote ? line.host : s.cwd)) {
        const branch = (s.remote ? line.branch : this.git(s.cwd).branch) ?? "";
        if (branch !== s.branch) {
          s.branch = branch;
          out.push({ type: "argus", subtype: "meta", branch });
        }
      }
    }
    this.add(s, out, line.t, now);
    return true;
  }

  /** Records events that happened at `t`, and passes them on. */
  private add(s: Live, events: readonly AgentEvent[], t: number, now: number): void {
    const stamped = events.map((e) => ({ ...e, _t: Math.max(0, t - s.start), seq: ++s.seq }) as AgentEvent);
    appendFileSync(s.file, stamped.map((e) => `${JSON.stringify(e)}\n`).join(""));
    s.touched = now;
    for (const e of stamped) {
      s.events.push(e);
      for (const fn of s.listeners) fn(e);
    }
  }

  /** The session's state in memory: carried on from its recording if it has one, else new. */
  private session(id: string, t: number): Live {
    const known = this.sessions.get(id);
    if (known) return known;
    const file = join(this.opts.runsDir, `${id}.jsonl`);
    mkdirSync(this.opts.runsDir, { recursive: true });
    const events = existsSync(file) ? parseJsonl(readFileSync(file, "utf8")) : [];
    const header = events.find((e) => e.type === "argus" && e.subtype === "header") as ArgusHeader | undefined;
    let branch = header?.branch ?? "";
    for (const e of events)
      if (e.type === "argus" && e.subtype === "meta" && typeof e.branch === "string") branch = e.branch;
    const listeners = new Set<(ev: AgentEvent) => void>();
    const s: Live = {
      id,
      events,
      file,
      ingest: resumeIngest(id, events),
      start: (header && Date.parse(header.created)) || t,
      seq: events.reduce((m, e) => Math.max(m, e.seq ?? 0), 0),
      cwd: header?.cwd ?? "",
      branch,
      remote: !!header?.host,
      touched: 0,
      summary: null,
      summarySeq: -1,
      listeners,
      onEvent: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
    this.sessions.set(id, s);
    return s;
  }
}
