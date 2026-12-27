#!/usr/bin/env node
// `argus hook <provider> [reply]`: what an agent's hooks run. Reads the hook's JSON from stdin and appends it,
// untouched, as one line to today's inbox file for the bridge to read. It imports nothing but Node and always exits
// 0: watching must never slow, change or fail the agent's work on its own.
//
// A hook's output can reach the agent, so it prints nothing, except where a provider reads silence as an answer:
// `continue` (Cursor's prompt hook, which holds the prompt back without it) and `object` (Antigravity, whose hooks
// must answer in JSON; an empty object decides nothing). Neither approves or denies anything.
//
// The one hook that decides is the permission hook of Claude Code and of Codex (`answer`), and only with what a
// person said in Argus. Claude Code asks in the terminal at the same moment and takes whichever answer comes first,
// so nothing waits on this. The hook leaves a file for the request (`~/.argus/asks/<id>.json`) and watches for `<id>.answer` beside it,
// which the bridge writes. It gives up when its file is gone: Claude Code does not say that the terminal answered
// first, so the session's later hooks see that it did and take the file away. No answer is ever made up: a hook
// that stops for any other reason prints nothing, and the terminal's prompt stands.
//
// Codex shows its prompt only once the hook is done, so there the hook must not keep a person at the terminal
// waiting. It waits only while a page of Argus is in front of someone (`asks/watching`, which the bridge touches) and
// only for a Codex that runs in a terminal, and it lets go as soon as anything is typed there, which it sees by when
// the terminal was last read from. Then Codex asks as it always does, and Argus is told where to answer.
//
// It also tells the agents this session goes on to start who started them. When a session starts, the hook puts
// `ARGUS_PARENT=<this session>` into the environment the provider gives the session's commands: Claude Code reads it
// from the file named by `CLAUDE_ENV_FILE`, and Cursor takes it from the reply (`session-env`). An agent launched
// from there inherits it, its own hook reports it, and the fleet draws the two as parent and child.
//
// Codex and Antigravity have no such way in, so there is a second way that needs nothing from the provider: the
// process tree. A hook is run by its agent, and an agent started by another agent's command is that agent's
// descendant. So each session's hook leaves a note naming the session beside its agent's process id
// (`~/.argus/lineage`), and a session nobody named a parent for looks up its own ancestors for such a note. The
// process table is read once per session; after that the answer is kept beside the session.
//
// On a machine other than the bridge's, it reports over HTTP instead of to a file: given a URL and a token
// (`ARGUS_URL` and `ARGUS_TOKEN`, or `{"url", "token"}` in `~/.argus/remote.json`), it posts the same line to the
// bridge's ingest listener, with this machine's name and the repository and branch of the folder the agent is in,
// which the bridge cannot look up for itself. A report that does not get through waits in a file and goes with the
// next one that does, whichever session sends it; the agent goes on meanwhile. What waited a day is dropped. A
// permission hook waits for its answer there too, asking the listener or the relay for it (`/asks/<id>`) instead of
// looking for a file; one that does not know of requests (an older relay) leaves it as a report.
//
// Nothing leaves this machine unless its repository was named: Argus is local only until someone lists the repositories
// that may report elsewhere (`~/.argus/share.json`, kept with `npm run share`; see `share.ts`). An address and a token
// say where, the list says what, and it takes both. A session anywhere else, or in a folder whose repository cannot be
// told, is written to this machine's own inbox as if there were no address. What waits to be sent is held to the list as
// it is then, so taking a repository off it also stops what had not gone yet.
//
// A copy of this file can also live in a project (`npm run hooks -- install <provider> --project <dir>`), for
// sandboxes that have the project and nothing else, such as a cloud session. The copy is the same code with
// `PROJECT_COPY` set. It is committed, so it runs for everyone who opens the project, and it reports only where it
// is certainly meant to: when `ARGUS_URL`, `ARGUS_TOKEN` and `ARGUS_SHARE` (the repositories, `owner/name` or `owner/*`)
// are in the environment, and not on a machine that has Argus's own inbox, whose own hook already reports. Everywhere
// else it does nothing.

import { type ExecFileSyncOptionsWithStringEncoding, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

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

const git: ExecFileSyncOptionsWithStringEncoding = {
  encoding: "utf8",
  timeout: 1500,
  stdio: ["ignore", "pipe", "ignore"],
  // an agent started from a git hook inherits these, and they would name that repository whatever the folder
  env: { ...env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined },
};

/**
 * `owner/name` from the origin remote of the repository a folder is in, as core's `repositoryOf` reads it: the same on
 * every machine, which the folder is not. Only those two parts leave this machine, never the address, which can hold a
 * credential. "" where there is none.
 */
function repositoryAt(cwd: string): string {
  try {
    const url = execFileSync("git", ["-C", cwd, "config", "--get", "remote.origin.url"], git).trim();
    const parts = /^(\/|\.|~|file:|[A-Za-z]:\\)/.test(url)
      ? []
      : url
          .replace(/[?#].*$/, "")
          .replace(/\/+$/, "")
          .replace(/\.git$/, "")
          .split(/[/:]/)
          .filter(Boolean);
    const name = parts.slice(-2).join("/");
    return parts.length >= 3 && /^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(name) ? name : "";
  } catch {
    return ""; // no remote called origin
  }
}

/** The repositories that may report off this machine, in lower case; none until someone names them. */
function shared(): string[] {
  let list: unknown;
  // a project's copy runs where there is no such file; what a project carries itself never decides for a machine
  if (PROJECT_COPY) list = (env.ARGUS_SHARE ?? "").split(/[\s,]+/);
  else {
    const file = join(env.ARGUS_HOME || join(homedir(), ".argus"), "share.json");
    list = readJson(file)?.repositories;
  }
  // a list that cannot be read, or an entry that names no owner, lets nothing out
  return (Array.isArray(list) ? list : [])
    .filter((v): v is string => typeof v === "string" && /^[\w.-]{1,100}\/([\w.-]{1,100}|\*)$/.test(v))
    .map((v) => v.toLowerCase());
}
function mayLeave(repository: unknown, list: string[]): boolean {
  if (typeof repository !== "string" || !repository) return false;
  const name = repository.toLowerCase();
  return list.includes(name) || list.includes(`${name.split("/")[0]}/*`);
}

/**
 * The folders a report is about: every one the session is in, and that of a file or folder the tool names, so that a
 * session in a repository on the list keeps to itself what it reads in one that is not. (What a shell command prints
 * from somewhere else cannot be told from here.)
 */
function foldersOf(p: Record<string, unknown>): string[] {
  const text = (v: unknown): v is string => typeof v === "string" && !!v;
  const folders = [p.cwd, p.workspace_roots, p.workspacePaths, env.CLAUDE_PROJECT_DIR].flat().filter(text);
  const input = (p.tool_input && typeof p.tool_input === "object" ? p.tool_input : {}) as Record<string, unknown>;
  for (const v of [p.file_path, input.file_path, input.notebook_path, input.path, input.workdir].filter(text)) {
    let at = resolve(folders[0] ?? "/", v);
    // a file, or one about to be made: the nearest folder there is
    while (!statSync(at, { throwIfNoEntry: false })?.isDirectory() && at !== dirname(at)) at = dirname(at);
    folders.push(at);
  }
  return [...new Set(folders)];
}

/** The repository a folder belongs to (a worktree's is its main checkout's) and its branch, as the bridge would find. */
function where(cwd: string): { repo?: string; branch?: string; repository?: string } {
  const name = repositoryAt(cwd);
  const named = name ? { repository: name } : {};
  try {
    const [common = "", branch = ""] = execFileSync(
      "git",
      ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir", "--abbrev-ref", "HEAD"],
      git,
    )
      .trim()
      .split("\n");
    if (!common) return named;
    return {
      repo: basename(common) === ".git" ? dirname(common) : common,
      ...(branch && branch !== "HEAD" ? { branch } : {}),
      ...named,
    };
  } catch {
    return named; // no commit yet, or no repository
  }
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "fish", "ksh", "tcsh", "csh", "env"]);
const readJson = (file: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/**
 * The session that started this one, or "". It also leaves this session's own note beside its agent's process, for
 * the sessions it goes on to start. One process can hold several sessions in turn (or at once, as an app does), so
 * the note names whichever reported last: the one whose command is running.
 *
 * `told` is the parent the environment names. It is exact where the provider set it for this session, but it is
 * also inherited: through a Codex session, which cannot change it, it still names the session above. So the
 * process tree's answer is taken when that session itself comes from the one the environment names, and the
 * environment's otherwise.
 */
function lineage(id: string, dir: string, told: string): string {
  const asTold = told === id ? "" : told;
  if (process.platform === "win32") return asTold;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const mine = join(dir, `s-${id}.json`);
    const note = (pid: number, start: string) => {
      const file = join(dir, `p-${pid}.json`);
      if (readJson(file)?.session !== id || readJson(file)?.start !== start)
        writeFileSync(file, JSON.stringify({ session: id, start }), { mode: 0o600 });
    };
    const known = readJson(mine);
    if (known && typeof known.pid === "number" && typeof known.start === "string") {
      note(known.pid, known.start);
      return typeof known.parent === "string" ? known.parent : "";
    }

    // every process: its parent, when it started (a process id is reused, a start time with it is not) and its name
    const table = new Map<number, { ppid: number; start: string; name: string }>();
    const ps = execFileSync("ps", ["-axo", "pid=,ppid=,lstart=,comm="], {
      encoding: "utf8",
      timeout: 2000,
      env: { ...env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 16 * 1024 * 1024,
    });
    for (const row of ps.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+((?:\S+\s+){4}\S+)\s+(.*)$/.exec(row);
      if (m) table.set(Number(m[1]), { ppid: Number(m[2]), start: m[3] as string, name: basename(m[4] as string) });
    }
    // this hook's ancestors, nearest first; the first that is not a shell is the agent that ran it
    const up: number[] = [];
    for (let pid = process.ppid; pid > 1 && table.has(pid) && up.length < 40; pid = table.get(pid)?.ppid ?? 0)
      up.push(pid);
    const at = up.findIndex((pid) => !SHELLS.has((table.get(pid)?.name ?? "").replace(/^-/, "")));
    if (at < 0) return asTold;
    const agent = up[at] as number;
    let found = "";
    for (const pid of up.slice(at + 1)) {
      const theirs = readJson(join(dir, `p-${pid}.json`));
      if (
        theirs &&
        theirs.start === table.get(pid)?.start &&
        typeof theirs.session === "string" &&
        theirs.session !== id
      ) {
        found = theirs.session;
        break;
      }
    }
    // is the session the tree found a descendant of the one the environment names?
    let between = false;
    for (let s = found, hops = 0; asTold && s && hops < 20 && !between; hops++) {
      s = String(readJson(join(dir, `s-${s}.json`))?.parent ?? "");
      between = s === asTold;
    }
    const parent = asTold && !between ? asTold : found;
    const start = table.get(agent)?.start ?? "";
    writeFileSync(mine, JSON.stringify({ pid: agent, start, parent }), { mode: 0o600 });
    note(agent, start);
    // tidy: notes for processes that have ended, and sessions' answers a day old (one still going asks again)
    for (const f of readdirSync(dir)) {
      const pid = /^p-(\d+)\.json$/.exec(f)?.[1];
      const file = join(dir, f);
      if (pid ? !table.has(Number(pid)) : f.startsWith("s-") && Date.now() - statSync(file).mtimeMs > 86_400_000)
        unlinkSync(file);
    }
    return parent;
  } catch {
    return asTold;
  }
}

/** The most that goes in one request: under what the listener and the relay take. */
const POST_MAX = 900_000;
/**
 * Posts a line, with any that did not get through before in front of it. Each waits in a file of its own, named by
 * when it was written so they go in order, and is taken by renaming it so that two hooks never send the same one.
 */
async function post(to: { url: string; token: string }, line: string, outbox: string, list: string[]): Promise<void> {
  const taken: string[] = [];
  const texts: string[] = [];
  let size = line.length;
  try {
    for (const name of readdirSync(outbox).sort()) {
      const file = join(outbox, name);
      if (Date.now() - statSync(file).mtimeMs > 86_400_000) unlinkSync(file);
      if (!name.endsWith(".json") || !existsSync(file)) continue;
      const text = readFileSync(file, "utf8");
      // kept from before its repository was taken off the list, or before there was one
      if (!mayLeave(readJson(file)?.repository, list)) {
        unlinkSync(file);
        continue;
      }
      if (size + text.length > POST_MAX) break;
      renameSync(file, `${file}.${process.pid}`);
      taken.push(file);
      texts.push(text);
      size += text.length;
    }
  } catch {
    // no outbox, or another hook took the file first: send what there is
  }
  let sent = false;
  let refused = false;
  try {
    const res = await fetch(`${to.url.replace(/\/+$/, "")}/ingest`, {
      method: "POST",
      headers: { authorization: `Bearer ${to.token}`, "content-type": "application/x-ndjson" },
      body: [...texts, line].join(""),
      signal: AbortSignal.timeout(3000),
    });
    sent = res.ok;
    // it was reached and will not take this: a wrong token, or a line it cannot read. Trying again changes nothing
    refused = res.status >= 400 && res.status < 500;
  } catch {
    // not reached
  }
  if (sent) for (const f of taken) unlinkSync(`${f}.${process.pid}`);
  else {
    for (const f of taken) renameSync(`${f}.${process.pid}`, f);
    if (refused) return;
    mkdirSync(outbox, { recursive: true, mode: 0o700 });
    writeFileSync(join(outbox, `${Date.now()}-${String(process.pid).padStart(7, "0")}.json`), line, { mode: 0o600 });
  }
}

/** Sibling calls of one step ask at the same moment; a call started this long after a request is the next step. */
const NEXT_STEP_MS = 3000;
/** A request left open this long has no hook behind it any more. */
const ASK_MAX_MS = 2 * 86_400_000;
const callOf = (p: Record<string, unknown>) => JSON.stringify([p.tool_name, p.tool_input]);

/** Takes away the session's requests that this hook call shows were answered in the terminal. */
function settle(dir: string, p: Record<string, unknown>): void {
  const event = p.hook_event_name;
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return; // nothing was ever asked
  }
  for (const name of names) {
    const file = join(dir, name);
    const a = readJson(file);
    if (!a) continue;
    const age = Date.now() - Number(a.t);
    const own = a.session === p.session_id;
    const same = own && a.agent === (p.agent_id ?? "");
    if (
      age > ASK_MAX_MS ||
      (own && event === "SessionEnd") ||
      (same && /^(Stop|SubagentStop|UserPromptSubmit)$/.test(String(event))) ||
      (same && event === "PreToolUse" && age > NEXT_STEP_MS) ||
      (same && /^PostToolUse(Failure)?$/.test(String(event)) && a.call === callOf(p))
    )
      rmSync(file, { force: true });
  }
}

/** What a person answered in Argus (core's `ControlResponse`), as the decision Claude Code reads. */
function decision(a: Record<string, unknown>, p: Record<string, unknown>): Record<string, unknown> | null {
  const input = (p.tool_input ?? {}) as Record<string, unknown>;
  const deny = (message: unknown, fallback: string) => ({
    behavior: "deny",
    message: typeof message === "string" && message ? message : fallback,
    ...(a.interrupt === true ? { interrupt: true } : {}),
  });
  // Codex refuses an answer with anything more in it, and asks nothing but permission
  if (provider === "codex")
    return a.kind !== "permission"
      ? null
      : a.behavior === "allow"
        ? { behavior: "allow" }
        : { behavior: "deny", message: deny(a.message, "The user denied this.").message };
  if (a.kind === "permission")
    return a.behavior === "allow" ? { behavior: "allow" } : deny(a.message, "The user denied this.");
  if (a.kind === "question")
    return a.answers
      ? {
          behavior: "allow",
          updatedInput: { ...input, answers: a.answers, ...(a.annotations ? { annotations: a.annotations } : {}) },
        }
      : deny("", "The user skipped the question. Go on with your best judgement.");
  if (a.kind === "plan")
    return a.approve === true
      ? {
          behavior: "allow",
          // Claude Code takes an approval of a plan only with its input
          updatedInput: input,
          ...(a.mode === "acceptEdits"
            ? { updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] }
            : {}),
        }
      : deny(a.feedback, "The user wants to keep planning.");
  return null;
}

/** The bridge touches `asks/watching` this often at least while a page of Argus is in front of someone. */
const WATCHING_MS = 25_000;
function watchedHere(dir: string): boolean {
  try {
    return Date.now() - statSync(join(dir, "watching")).mtimeMs < WATCHING_MS;
  } catch {
    return false;
  }
}

/** Whether anything was typed in the agent's terminal since this was called; null when it runs in none. */
function terminal(): (() => boolean) | null {
  if (process.platform === "win32") return null;
  try {
    // the agent, or a shell it ran this with; both are in its terminal
    const tty = execFileSync("ps", ["-o", "tty=", "-p", String(process.ppid)], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!/^(tty|pts\/)\w+$/.test(tty)) return null;
    const read = () => statSync(join("/dev", tty)).atimeMs;
    const before = read();
    return () => read() !== before;
  } catch {
    return null;
  }
}

/** A request at the listener or the relay. What it says back, or null when it was not reached or knows of none. */
async function desk(
  to: { url: string; token: string },
  method: string,
  id: string,
  signal: AbortSignal,
): Promise<{ watching?: unknown; answer?: unknown } | null> {
  try {
    const res = await fetch(`${to.url.replace(/\/+$/, "")}/asks/${id}`, {
      method,
      headers: { authorization: `Bearer ${to.token}` },
      signal,
    });
    if (!res.ok) return null;
    return res.status === 204 ? {} : ((await res.json()) as { watching?: unknown; answer?: unknown });
  } catch {
    return null;
  }
}

interface Waiting {
  dir: string;
  id: string;
  /** where the answer comes from, when that is not a file here */
  to: { url: string; token: string } | null;
  /** the agent's own prompt waits for this hook: how to tell that it must not any longer */
  yields: (() => boolean) | null;
  /** reports that the request is asked in the terminal now */
  release: () => void | Promise<void>;
}

/** Waits for the answer to a request; "" when it was given elsewhere, or is to be. */
async function answered(w: Waiting, p: Record<string, unknown>): Promise<string> {
  const file = join(w.dir, `${w.id}.json`);
  const answer = join(w.dir, `${w.id}.answer`);
  const parent = process.ppid;
  const stop = new AbortController();
  let watching = true;
  let said: Record<string, unknown> | null = null;
  const { to } = w;
  if (to)
    void (async () => {
      while (!stop.signal.aborted && !said) {
        const got = await desk(to, "GET", w.id, AbortSignal.any([stop.signal, AbortSignal.timeout(30_000)]));
        if (got?.answer && typeof got.answer === "object") said = got.answer as Record<string, unknown>;
        else if (got) watching = got.watching === true;
        // out of reach for now: the answer may still come
        else if (!stop.signal.aborted) await new Promise((r) => setTimeout(r, 2000));
      }
    })();
  let took = false;
  try {
    while (existsSync(file) && process.ppid === parent) {
      if (!to && existsSync(answer)) {
        said = readJson(answer);
        // taking it away tells the bridge that it arrived
        rmSync(answer, { force: true });
        if (!said) return "";
      }
      if (said) {
        took = true;
        const d = decision(said, p);
        return d ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: d } }) : "";
      }
      if (w.yields && (w.yields() || !(to ? watching : watchedHere(w.dir)))) {
        await w.release();
        return "";
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return "";
  } finally {
    stop.abort();
    rmSync(file, { force: true });
    // the same, for an answer that came from afar; said twice if need be, since the page waits to hear it
    if (to)
      for (let tries = 0; tries < 2; tries++)
        if (await desk(to, "DELETE", took ? w.id : `${w.id}?left=1`, AbortSignal.timeout(1500))) break;
  }
}

/** The environment this session's commands should run with: it is their parent, and they are not hosted by Argus. */
const forChildren = (id: string) => ({ ARGUS_PARENT: id, ARGUS_HOSTED: "" });

let given = "";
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
      const at = remote();
      const list = at ? shared() : [];
      const folders = list.length ? foldersOf(payload) : [];
      const to = folders.length && folders.every((f) => mayLeave(repositoryAt(f), list)) ? at : null;
      const inbox = env.ARGUS_INBOX || join(env.ARGUS_HOME || join(homedir(), ".argus"), "inbox");
      // a project's copy writes nothing on the machine it runs on, so it has no notes to leave or find
      const told = env.ARGUS_PARENT ?? "";
      const parent = id && !PROJECT_COPY ? lineage(id, join(dirname(inbox), "lineage"), told) : told;
      const line = {
        provider,
        t: Date.now(),
        ...(env.ARGUS_TASK ? { task: env.ARGUS_TASK } : {}),
        ...(parent ? { parent } : {}),
        payload: clip(payload),
      };
      if (PROJECT_COPY && (!to || existsSync(inbox))) {
        // a project's copy with nowhere to report, or on a machine whose own hook reports already: nothing to do
      } else {
        const asks = join(dirname(inbox), "asks");
        if (provider === "claude" && !PROJECT_COPY) settle(asks, payload);

        let report: (more?: Record<string, unknown>) => void | Promise<void>;
        if (to) {
          // the bridge is elsewhere: send the line, with what only this machine knows about where the agent is
          const here = { host: hostname(), ...where(folders[0] as string) };
          // a project's copy leaves nothing in anyone's home folder: what waits, waits with the temporary files
          const outbox = PROJECT_COPY
            ? join(tmpdir(), `argus-outbox-${userInfo().uid}`)
            : join(dirname(inbox), "outbox");
          report = (more) => post(to, `${JSON.stringify({ ...line, ...more, ...here })}\n`, outbox, list);
        } else {
          // prompts and tool output pass through here: the folder and its files are the user's alone
          mkdirSync(inbox, { recursive: true, mode: 0o700 });
          // one append per event, so lines from agents writing at once never interleave
          report = (more) =>
            appendFileSync(
              join(inbox, `${provider}-${new Date().toISOString().slice(0, 10)}.jsonl`),
              `${JSON.stringify({ ...line, ...more })}\n`,
              { mode: 0o600 },
            );
        }

        // a run without a terminal (`-p`, the Agent SDK) has its own way to answer, or means to go on without one;
        // Cursor runs Claude Code's hooks too, and decides for itself
        let ask =
          mode === "answer" &&
          payload.hook_event_name === "PermissionRequest" &&
          !(env.CLAUDE_CODE_ENTRYPOINT ?? "").startsWith("sdk") &&
          !("cursor_version" in payload)
            ? `ask-${process.pid}-${randomBytes(8).toString("hex")}`
            : "";
        // Codex: only where a person can take the prompt back, and only while there is someone to answer it in Argus
        const yields = provider === "codex" && ask ? terminal() : null;
        if (provider === "codex" && (!yields || (!to && !watchedHere(asks)))) ask = "";
        if (ask && to) {
          const known = await desk(to, "POST", ask, AbortSignal.timeout(2000));
          if (!known) ask = "";
          else if (yields && known.watching !== true) {
            await desk(to, "DELETE", ask, AbortSignal.timeout(1500));
            ask = "";
          }
        }
        if (ask) {
          mkdirSync(asks, { recursive: true, mode: 0o700 });
          const open = { session: payload.session_id, agent: payload.agent_id ?? "", call: callOf(payload), t: line.t };
          writeFileSync(join(asks, `${ask}.json`), JSON.stringify(open), { mode: 0o600 });
        }
        await report(ask ? { ask } : {});
        if (ask) {
          const release = () => report({ t: Date.now(), released: ask });
          given = await answered({ dir: asks, id: ask, to, yields, release }, payload);
        }
      }
    }
  }
} catch {
  // a hook that cannot report stays silent
}

const REPLY: Record<string, string> = { continue: '{"continue":true}', object: "{}" };
let reply = given || (REPLY[mode] ?? "");
// Cursor: a session-start hook's reply can set the session's environment
if (mode === "session-env") {
  const id = payload ? self(payload) : "";
  reply = id ? JSON.stringify({ env: forChildren(id) }) : "";
}
if (reply) process.stdout.write(reply);
// set, not called: stdout must drain first when it is a pipe
process.exitCode = 0;
