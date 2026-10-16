// The session list: every recording in the runs folder, summarised from its events (title, tags, turns, cost,
// agents, whether its agents can be resumed). Summaries are cached by file size and mtime, so listing stays cheap.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type AgentEvent, DEFAULT_AGENT, parseJsonl, type SessionSummary } from "@argus/core";
import { rosterOf } from "./workspace.ts";

export type { SessionSummary };

const cache = new Map<string, { key: string; summary: SessionSummary | null }>();

/** Summarises a recording. Returns null for files that are not session recordings. */
export function summarize(id: string, events: AgentEvent[], mtimeMs: number): SessionSummary | null {
  const header = events.find((e) => e.type === "argus" && e.subtype === "header") as
    | { created?: string; runtime?: string }
    | undefined;
  const turns = events.filter((e) => e.type === "argus" && e.subtype === "turn");
  if (!header && !turns.length) return null;
  let title = "";
  let tags: string[] = [];
  let forkedFrom: string | undefined;
  let work = id;
  const cost = new Map<string, number>();
  let resumable = false;
  for (const e of events) {
    if (e.type === "argus" && e.subtype === "meta") {
      if (typeof e.title === "string") title = e.title;
      if (Array.isArray(e.tags)) tags = e.tags;
    }
    if (e.type === "argus" && e.subtype === "resumed" && e.fork) {
      forkedFrom = String(e.from);
      work = typeof e.work === "string" ? e.work : work;
    }
    // each agent's latest result carries its session's running cost
    if (e.type === "result" && typeof e.total_cost_usd === "number")
      cost.set(e.agent ?? DEFAULT_AGENT, e.total_cost_usd);
    if (e.type === "system" && e.subtype === "init" && typeof e.session_id === "string") resumable = true;
  }
  const first = turns[0] as { text?: string } | undefined;
  const created = header?.created ?? new Date(mtimeMs).toISOString();
  const lastT = Math.max(0, ...events.map((e) => e._t ?? 0));
  return {
    id,
    title: title || (first?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || id,
    tags,
    created,
    updated: Math.max(Date.parse(created) + lastT, mtimeMs) || mtimeMs,
    turns: turns.length,
    costUsd: [...cost.values()].reduce((a, b) => a + b, 0),
    agents: rosterOf(events).map((a) => a.name),
    resumable,
    ...(forkedFrom ? { forkedFrom } : {}),
    work,
    ...(header?.runtime ? { runtime: header.runtime } : {}),
  };
}

/** Every session recording in `dir`, newest first. */
export function listRecordings(dir: string): SessionSummary[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const out: SessionSummary[] = [];
  for (const name of names) {
    const file = join(dir, name);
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
