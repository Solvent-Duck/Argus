// Where agents on other machines report. A second, separate listener from the bridge's own: the bridge serves the
// page and can approve tool calls, so it stays on this machine only, while this one can be opened to a network and
// does exactly one thing. `POST /ingest` with the token takes hook lines (what `hook.ts` sends when it is given a
// URL) and appends them to the same inbox the local hooks write to, so the rest of the pipeline is unchanged.
//
// It speaks plain HTTP. Prompts and tool output pass through it, so across a network it belongs behind something
// that encrypts: an SSH tunnel, a VPN, or a reverse proxy with TLS.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { HOOK_PROVIDERS, parseHookLine } from "@argus/core";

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

export interface IngestOptions {
  /** the inbox the bridge reads */
  dir: string;
  token: string;
}

/** The listener. It answers nothing but `POST /ingest`, and that only with the token. */
export function createIngest(o: IngestOptions): Server {
  const want = Buffer.from(o.token);
  return createServer(async (req, res) => {
    const end = (status: number, body = "") => {
      res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
      res.end(body);
    };
    try {
      if (req.method !== "POST" || (req.url ?? "").split("?")[0] !== "/ingest") return end(404, "Not found.");
      const given = Buffer.from(String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
      if (given.length !== want.length || !timingSafeEqual(given, want)) return end(401, "Missing or invalid token.");
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > INGEST_LIMIT) return end(413, "Too much in one request.");
      }
      // one hook call a line; anything that is not one is left out rather than failing the rest
      const from = req.socket.remoteAddress ?? "elsewhere";
      const byProvider = new Map<string, string[]>();
      for (const text of body.split("\n")) {
        const line = text.trim() && parseHookLine(text);
        if (!line || !HOOK_PROVIDERS.includes(line.provider)) continue;
        // every line taken here says which machine it came from: the bridge must not go looking in its own folders
        // for a session that runs somewhere else
        const stamped = { ...line, host: line.host || from };
        const list = byProvider.get(line.provider);
        if (list) list.push(JSON.stringify(stamped));
        else byProvider.set(line.provider, [JSON.stringify(stamped)]);
      }
      mkdirSync(o.dir, { recursive: true, mode: 0o700 });
      const day = new Date().toISOString().slice(0, 10);
      let taken = 0;
      for (const [provider, lines] of byProvider) {
        // one append for the request's lines, so they never interleave with a local hook's
        appendFileSync(join(o.dir, `${provider}-${day}.jsonl`), `${lines.join("\n")}\n`, { mode: 0o600 });
        taken += lines.length;
      }
      return end(taken ? 204 : 400, taken ? "" : "No hook lines in the request.");
    } catch {
      if (!res.headersSent) end(500, "Could not take that.");
    }
  });
}
