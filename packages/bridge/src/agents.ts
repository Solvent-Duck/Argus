#!/usr/bin/env node
// Starts agents in the Argus that is running, from a terminal or from another agent, and hears back from them.
//
//   npm run agents -- providers                          who can be started here
//   npm run agents -- start cursor --count 2 "a task"    two Cursor agents on the same task
//   npm run agents -- start codex "one task" "another"   one agent for each task
//        --cwd <folder>      where they work (the folder this runs in)
//        --mode <mode>       default (asks first), acceptEdits, plan, dontAsk
//        --model <id>  --task <label>  --parent <session>
//        --wait              and wait for them, as `wait` does
//   npm run agents -- wait <id>... [--timeout 540]       until each has finished its turn; prints what it said
//   npm run agents -- say <id> "a message"               another turn for one of them
//   npm run agents -- list                               the sessions open now
//   npm run agents -- stop <id>...                       end them
//
// They run in Argus like any other session: on the canvas, with their requests answered there. This command never
// answers a request itself, so an agent that starts others cannot also approve what they do.
// Exits 0 when every agent finished, 1 when one failed, 2 when one is still working at the timeout.
// ARGUS_BRIDGE_URL is where Argus is (http://localhost:8787).

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type AgentEvent, parseJsonl, type SessionSummary } from "@argus/core";

const MOST = 8;
const COLORS = ["#2f56e0", "#0f8a6d", "#b4541a", "#8a3fb0", "#b02a5b", "#4b6a12", "#1a7fa8", "#6b5a45"];

export interface Io {
  url: string;
  cwd: string;
  /** the session this runs in, when Argus knows it */
  parent?: string;
  say: (line: string) => void;
  /** how often to look again while waiting, in ms */
  every?: number;
}

class Problem extends Error {}

function client(url: string) {
  let token = "";
  const get = async (path: string) => {
    let res: Response;
    try {
      res = await fetch(`${url}${path}`);
    } catch {
      throw new Problem(`Argus is not running at ${url}. Start it with \`npm start\` in the Argus folder.`);
    }
    if (!res.ok) throw new Problem(await res.text());
    return res;
  };
  return {
    json: async <T>(path: string) => (await (await get(path)).json()) as T,
    text: async (path: string) => (await get(path)).text(),
    post: async <T>(path: string, body: unknown = {}) => {
      token ||= ((await (await get("/api/token")).json()) as { token: string }).token;
      const res = await fetch(`${url}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-argus-token": token },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Problem(await res.text());
      return (await res.json()) as T;
    },
  };
}
type Client = ReturnType<typeof client>;

/** What its last turn came to; null while that turn has no result yet. */
export function lastResult(events: readonly AgentEvent[]): { text: string; failed: boolean } | null {
  let out: { text: string; failed: boolean } | null = null;
  for (const e of events) {
    if (e.type === "argus" && e.subtype === "turn") out = null;
    else if (e.type === "result") {
      const r = e as { result?: unknown; is_error?: boolean };
      out = { text: typeof r.result === "string" ? r.result.trim() : "", failed: !!r.is_error };
    }
  }
  return out;
}

const nameOf = (s: SessionSummary | undefined, id: string) => s?.agents[0] ?? id;

async function wait(api: Client, ids: readonly string[], seconds: number, io: Io): Promise<number> {
  const until = Date.now() + seconds * 1000;
  const left = new Set(ids);
  const told = new Map<string, string>();
  let failed = false;
  for (;;) {
    const all = await api.json<SessionSummary[]>("/api/sessions");
    for (const id of left) {
      const s = all.find((x) => x.id === id);
      if (!s) throw new Problem(`There is no session ${id}.`);
      if (s.status === "requires_action") {
        const asks = s.asks || "a request";
        if (told.get(id) !== asks) io.say(`${nameOf(s, id)} (${id}) is waiting for you in Argus: ${asks}`);
        told.set(id, asks);
        continue;
      }
      told.delete(id);
      if (s.status === "running" || s.status === "starting") continue;
      const r = lastResult(parseJsonl(await api.text(`/api/recordings/${encodeURIComponent(id)}.jsonl`)));
      // open, and its turn not begun: it is on its way
      if (!r && s.open) continue;
      left.delete(id);
      failed ||= !r || r.failed;
      const how = !r ? "ended without an answer" : r.failed ? "failed" : "finished";
      io.say(`\n=== ${nameOf(s, id)} (${id}) ${how}\n${r?.text || "(it said nothing)"}`);
    }
    if (!left.size) return failed ? 1 : 0;
    if (Date.now() >= until) {
      io.say(`\nStill working after ${seconds} s: ${[...left].join(" ")}`);
      return 2;
    }
    await new Promise((r) => setTimeout(r, io.every ?? 1000));
  }
}

export async function run(argv: string[], io: Io): Promise<number> {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      count: { type: "string" },
      cwd: { type: "string" },
      mode: { type: "string" },
      model: { type: "string" },
      task: { type: "string" },
      parent: { type: "string" },
      timeout: { type: "string", default: "540" },
      wait: { type: "boolean", default: false },
    },
  });
  const [what = "", ...rest] = positionals;
  const api = client(io.url);
  const seconds = Number(v.timeout);
  if (!(seconds >= 0)) throw new Problem("--timeout is a number of seconds.");

  if (what === "providers") {
    for (const p of await api.json<{ id: string; name: string }[]>("/api/providers")) io.say(`${p.id}\t${p.name}`);
    return 0;
  }
  if (what === "list") {
    const open = (await api.json<SessionSummary[]>("/api/sessions")).filter((s) => s.open);
    for (const s of open) io.say(`${s.id}\t${s.agents.join(", ")}\t${s.status}\t${s.title}`);
    if (!open.length) io.say("Nothing is open.");
    return 0;
  }
  if (what === "start") {
    const [provider = "", ...tasks] = rest;
    if (!provider || !tasks.length) throw new Problem('Say who and what: start cursor --count 2 "the task"');
    const known = await api.json<{ id: string; name: string }[]>("/api/providers");
    const who = known.find((p) => p.id === provider.toLowerCase());
    if (!who) throw new Problem(`Argus cannot start "${provider}". It has: ${known.map((p) => p.id).join(", ")}.`);
    const count = v.count === undefined ? tasks.length : Number(v.count);
    if (!Number.isInteger(count) || count < 1 || count > MOST) throw new Problem(`--count is 1 to ${MOST}.`);
    if (tasks.length > 1 && count !== tasks.length)
      throw new Problem("Give one task for all of them, or one for each and no --count.");
    const parent = v.parent ?? io.parent;
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const name = count > 1 ? `${who.name} ${i + 1}` : who.name;
      const { id } = await api.post<{ id: string }>("/api/sessions", {
        prompt: tasks[i] ?? tasks[0],
        cwd: resolve(io.cwd, v.cwd ?? "."),
        background: true,
        roster: [{ name, color: COLORS[i], ...(who.id === "claude" ? {} : { provider: who.id }) }],
        ...(v.mode ? { permissionMode: v.mode } : {}),
        ...(v.model ? { model: v.model } : {}),
        ...(v.task ? { task: v.task } : {}),
        ...(parent ? { parent } : {}),
      });
      ids.push(id);
      io.say(`${id}\t${name}`);
    }
    return v.wait ? wait(api, ids, seconds, io) : 0;
  }
  if (what === "wait" && rest.length) return wait(api, rest, seconds, io);
  if (what === "say" && rest.length === 2) {
    const [id = "", text = ""] = rest;
    await api.post(`/api/sessions/${encodeURIComponent(id)}/messages`, { text });
    return v.wait ? wait(api, [id], seconds, io) : 0;
  }
  if (what === "stop" && rest.length) {
    for (const id of rest) await api.post(`/api/sessions/${encodeURIComponent(id)}/close`);
    return 0;
  }
  throw new Problem("Use: providers | start <who> <task>... | wait <id>... | say <id> <text> | list | stop <id>...");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  run(process.argv.slice(2), {
    url: (env.ARGUS_BRIDGE_URL || "http://localhost:8787").replace(/\/+$/, ""),
    // npm runs scripts from the repository: the folder the person was in is what they mean
    cwd: env.INIT_CWD || process.cwd(),
    ...(env.ARGUS_PARENT ? { parent: env.ARGUS_PARENT } : {}),
    say: (line) => console.log(line),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (err: Error) => {
      console.error(err.message);
      process.exitCode = 1;
    },
  );
}
