// Where agents on other machines report. A second, separate listener from the bridge's own: the bridge serves the
// page and can approve tool calls, so it stays on this machine only, while this one can be opened to a network and
// does two things. `POST /ingest` with the token takes hook lines (what `hook.ts` sends when it is given a URL) and
// appends them to the same inbox the local hooks write to, so the rest of the pipeline is unchanged. `/asks/<id>` is
// where a hook waits for the answer to its request (`@argus/relay/asks`); the answers come from the bridge itself,
// never over this listener.
//
// It speaks plain HTTP. Prompts and tool output pass through it, so across a network it belongs behind something
// that encrypts: an SSH tunnel, a VPN, or a reverse proxy with TLS.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { HOOK_PROVIDERS, parseHookLine } from "@argus/core";
import type { Asks } from "@argus/relay/asks";
import type { FarAsks } from "./runtime/inbox.ts";

/** The most one request may carry. A hook line is a few kilobytes; long strings are cut before they are sent. */
export const INGEST_LIMIT = 1024 * 1024;

/** The token remote hooks must send, kept in a file only its owner can read; made the first time it is needed. */
export function ingestToken(file: string): string {
  if (existsSync(file)) {
    const t = readFileSync(file, "utf8").trim();
    if (t.length >= 24) return t;
  }
  const token = randomBytes(32).toString("base64url");
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

/**
 * Appends hook lines that came from another machine to the inbox, and says how many it took. One hook call a
 * line; anything that is not one is left out rather than failing the rest. Every line taken says which machine it
 * came from (`from` if it does not say itself): the bridge must not go looking in its own folders for a session
 * that runs somewhere else.
 */
export function appendHookLines(dir: string, texts: readonly string[], from: string): number {
  const byProvider = new Map<string, string[]>();
  for (const text of texts) {
    const line = text.trim() && parseHookLine(text);
    if (!line || !HOOK_PROVIDERS.includes(line.provider)) continue;
    const stamped = JSON.stringify({ ...line, host: line.host || from });
    const list = byProvider.get(line.provider);
    if (list) list.push(stamped);
    else byProvider.set(line.provider, [stamped]);
  }
  if (!byProvider.size) return 0;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const day = new Date().toISOString().slice(0, 10);
  let taken = 0;
  for (const [provider, lines] of byProvider) {
    // one append for the lot, so they never interleave with a local hook's
    appendFileSync(join(dir, `${provider}-${day}.jsonl`), `${lines.join("\n")}\n`, { mode: 0o600 });
    taken += lines.length;
  }
  return taken;
}

/** The requests that wait at the listener, as the inbox reaches them. */
export const askedHere = (asks: Asks): FarAsks => ({
  state(ask) {
    const { open, over } = asks.list();
    return open.includes(ask) ? "open" : over.includes(ask) ? "over" : "unknown";
  },
  answer: (ask, response) => asks.give(ask, JSON.stringify(response)),
});

export interface IngestOptions {
  /** the inbox the bridge reads */
  dir: string;
  token: string;
  /** the requests its hooks wait on; without it none can */
  asks?: Asks;
}

/** The listener. It answers nothing but `POST /ingest` and `/asks/<id>`, and those only with the token. */
export function createIngest(o: IngestOptions): Server {
  const want = Buffer.from(o.token);
  return createServer(async (req, res) => {
    const end = (status: number, body = "") => {
      res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
      res.end(body);
    };
    try {
      const path = (req.url ?? "").split("?")[0] ?? "";
      const asking = !!o.asks && path.startsWith("/asks/");
      if (!asking && (req.method !== "POST" || path !== "/ingest")) return end(404, "Not found.");
      const given = Buffer.from(String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
      if (given.length !== want.length || !timingSafeEqual(given, want)) return end(401, "Missing or invalid token.");
      if (asking) return (await o.asks?.serve(req, res, path)) ? undefined : end(404, "Not found.");
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > INGEST_LIMIT) return end(413, "Too much in one request.");
      }
      const taken = appendHookLines(o.dir, body.split("\n"), req.socket.remoteAddress ?? "elsewhere");
      return end(taken ? 204 : 400, taken ? "" : "No hook lines in the request.");
    } catch {
      if (!res.headersSent) end(500, "Could not take that.");
    }
  });
}
