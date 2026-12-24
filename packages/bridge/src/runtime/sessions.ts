// The session list: every recording in the runs folder, summarised from its events (title, tags, turns, cost,
// agents, whether its agents can be resumed). Summaries are cached by file size and mtime, so listing stays cheap.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import {
  type AgentEvent,
  type ArgusHeader,
  clip,
  commitOf,
  DEFAULT_AGENT,
  docMarks,
  freshDocs,
  isAsk,
  isPlaceholderTurn,
  isSecretFile,
  logDocs,
  parseJsonl,
  promptTitle,
  repositoryOf,
  type SessionDigest,
  type SessionStatus,
  type SessionSummary,
  type SessionTrail,
  saidIn,
  toolVerb,
  trailOf,
  waitingAfter,
} from "@argus/core";
import { rosterOf } from "./workspace.ts";

export type { SessionSummary };

const cache = new Map<string, { key: string; summary: SessionSummary | null }>();

/** How long a repository's remote is remembered: it hardly ever changes, and every summary asks. */
const REMOTE_TTL_MS = 5 * 60_000;
const remotes = new Map<string, { repository: string; at: number }>();
/** `owner/name` from the `origin` remote of a repository on this machine, or "" when it has none. */
export function repositoryAt(repo: string, now = Date.now()): string {
  const known = remotes.get(repo);
  if (known && now - known.at < REMOTE_TTL_MS) return known.repository;
  let repository = "";
  try {
    repository = repositoryOf(
      execFileSync("git", ["-C", repo, "config", "--get", "remote.origin.url"], {
        encoding: "utf8",
        timeout: 2000,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } catch {
    // not a repository any more, or one with no remote called origin
  }
  remotes.set(repo, { repository, at: now });
  return repository;
}

/** Summarises a recording. Returns null for files that are not session recordings. */
export function summarize(id: string, events: AgentEvent[], mtimeMs: number): SessionSummary | null {
  const header = events.find((e) => e.type === "argus" && e.subtype === "header") as ArgusHeader | undefined;
  const turns = events.filter((e) => e.type === "argus" && e.subtype === "turn");
  if (!header && !turns.length) return null;
  let title = "";
  let tags: string[] = [];
  let forkedFrom: string | undefined;
  let work = id;
  const cost = new Map<string, number>();
  let resumable = false;
  // a watched session is never open here, so its status and what it is doing come from its recording
  const watched = header?.runtime === "hook";
  let branch = header?.branch;
  // a session on another machine said its repository's name; for one here it is looked up, old recordings too
  const repository = header?.repository ?? (header?.repo && !header.host ? repositoryAt(header.repo) : "");
  let status: SessionStatus | undefined;
  let verb = "";
  let waiting: SessionDigest["waiting"] = [];
  const commits: string[] = [];
  const docs = freshDocs({ cwd: header?.cwd, repo: header?.repo });
  for (const e of events) {
    logDocs(docs, e);
    waiting = waitingAfter(waiting, e);
    if (e.type === "argus" && e.subtype === "meta") {
      if (typeof e.title === "string") title = e.title;
      if (Array.isArray(e.tags)) tags = e.tags;
      if (typeof e.branch === "string") branch = e.branch;
    }
    if (watched && e.type === "argus" && e.subtype === "session") status = e.state as SessionStatus;
    if (e.type === "assistant") {
      const content = (e.message as { content?: unknown } | undefined)?.content;
      for (const b of Array.isArray(content) ? content : [])
        if (b?.type === "tool_use" && typeof b.name === "string") {
          verb = toolVerb(b.name, b.input ?? {});
          // by title: one that failed matches nothing in the repository's history
          const command = b.name === "Bash" ? b.input?.command : undefined;
          const made =
            typeof command === "string" &&
            commitOf({ status: "done", label: "", extra: { type: "command", command: command } });
          if (made && !commits.includes(made)) commits.push(made);
        }
    }
    if (e.type === "argus" && e.subtype === "resumed" && e.fork) {
      forkedFrom = String(e.from);
      work = typeof e.work === "string" ? e.work : work;
    }
    // each agent's latest result carries its session's running cost
    if (e.type === "result" && typeof e.total_cost_usd === "number")
      cost.set(e.agent ?? DEFAULT_AGENT, e.total_cost_usd);
    // only a session Argus ran can be picked up again here
    if (!watched && e.type === "system" && e.subtype === "init" && typeof e.session_id === "string") resumable = true;
  }
  // a session is named by the first thing someone said to it: not by a turn that stands in for a prompt Argus
  // never saw, nor by one that is all the provider's own text (an event, a reminder, a command's output)
  const prompts = turns.map((t) => (t as { text?: string }).text);
  const seen = prompts.filter((t) => !isPlaceholderTurn(t));
  const named = seen.map(saidIn).find(Boolean) || promptTitle(seen[0]) || promptTitle(prompts[0]);
  const roster = rosterOf(events);
  const lead = roster[0];
  const providers = [...new Set(roster.map((a) => a.provider ?? "claude"))];
  const created = header?.created ?? new Date(mtimeMs).toISOString();
  const marks = docMarks(docs, Date.parse(created) || 0);
  const lastT = Math.max(0, ...events.map((e) => e._t ?? 0));
  return {
    id,
    title: title || named.slice(0, 120) || id,
    tags,
    created,
    updated: Math.max(Date.parse(created) + lastT, mtimeMs) || mtimeMs,
    turns: turns.length,
    costUsd: [...cost.values()].reduce((a, b) => a + b, 0),
    agents: roster.map((a) => a.name),
    resumable,
    ...(forkedFrom ? { forkedFrom } : {}),
    work,
    ...(header?.runtime ? { runtime: header.runtime } : {}),
    // who runs it: the header says for a watched session, the lead's profile for one started here
    ...(header?.provider || lead?.provider ? { provider: header?.provider ?? lead?.provider } : {}),
    ...(providers.length > 1 ? { providers } : {}),
    ...(header?.origin ? { origin: header.origin } : {}),
    ...(header?.cwd ? { cwd: header.cwd } : {}),
    ...(header?.repo ? { repo: header.repo } : {}),
    ...(repository ? { repository } : {}),
    ...(branch ? { branch } : {}),
    ...(header?.task ? { task: header.task } : {}),
    ...(header?.parent ? { parent: header.parent } : {}),
    ...(header?.host ? { host: header.host } : {}),
    ...(status ? { status } : {}),
    // whether a session run here is working is for the manager to say; one that is watched says so itself
    ...(verb && (!watched || status === "running") ? { verb } : {}),
    ...(waiting[0] ? { asks: clip(waiting[0].text, 200) } : {}),
    ...(waiting.some((w) => isAsk(w.id)) ? { answerable: true } : {}),
    ...(commits.length ? { commits: commits.slice(-100) } : {}),
    ...(marks.length ? { docs: marks } : {}),
  };
}

/** The most of a file the page is given. */
const DOC_MAX = 1024 * 1024;
/**
 * The text of a file a session on this machine read or wrote, by its path in the repository; null for any other. The
 * page cannot name a file no agent touched, nor reach one outside the folder through a link.
 */
export function readDoc(s: SessionSummary, path: string): string | null {
  if (s.host || isSecretFile(path) || !s.docs?.some((d) => d.file === path)) return null;
  // the checkout it works in may not be the repository's main one
  for (const root of [s.cwd, s.repo]) {
    if (!root) continue;
    try {
      const file = realpathSync(join(root, path));
      if (!file.startsWith(realpathSync(root) + sep) || isSecretFile(file)) continue;
      const st = statSync(file);
      if (st.isFile() && st.size <= DOC_MAX) return readFileSync(file, "utf8");
    } catch {
      // not there: it is new, or gone, or in the other one
    }
  }
  return null;
}

const trails = new Map<string, { key: string; trail: SessionTrail }>();
/** What a session read, did and committed, from its recording; read again only when that has grown. */
export function readTrail(file: string): SessionTrail {
  const st = statSync(file);
  const key = `${st.size}:${st.mtimeMs}`;
  const known = trails.get(file);
  if (known?.key === key) return known.trail;
  const trail = trailOf(parseJsonl(readFileSync(file, "utf8")));
  trails.set(file, { key, trail });
  return trail;
}

/**
 * Every session recording in `dir`, newest first. `live` holds summaries already made from memory (the sessions
 * the inbox is following), so their files, which change with every event, are not read again.
 */
export function listRecordings(dir: string, live?: ReadonlyMap<string, SessionSummary>): SessionSummary[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const out: SessionSummary[] = [];
  for (const name of names) {
    const file = join(dir, name);
    const known = live?.get(name.slice(0, -".jsonl".length));
    if (known) {
      out.push(known);
      continue;
    }
    try {
      const st = statSync(file);
      const key = `${st.size}:${st.mtimeMs}`;
      let hit = cache.get(file);
      if (hit?.key !== key) {
        hit = {
          key,
          summary: summarize(name.slice(0, -".jsonl".length), parseJsonl(readFileSync(file, "utf8")), st.mtimeMs),
        };
        cache.set(file, hit);
      }
      if (hit.summary) out.push(hit.summary);
    } catch {
      // a file being written or removed mid-scan: skip it this time
    }
  }
  return out.sort((a, b) => b.updated - a.updated);
}
