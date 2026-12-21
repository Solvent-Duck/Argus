#!/usr/bin/env node
// The Argus relay: a place on the public internet where agents the bridge cannot be reached from (cloud sandboxes,
// machines on other networks) leave their hook lines, and from which the bridge, which stays on the user's own
// machine, collects them. It is deployed on its own (nothing here imports the rest of Argus) and holds no state
// beyond the lines not yet collected.
//
//   POST /ingest        Bearer <write token>   hook lines, one a line: what `hook.ts` sends when given a URL
//   GET  /pull?after=N&epoch=E  Bearer <read token>    the lines after N, for the bridge (E: the run N counts in)
//   GET  /health                               "ok"
//
// Two tokens, so what the agents carry cannot read anything back: an agent's environment holds the write token,
// which can only add lines; only the bridge holds the read token. Lines wait in memory, the oldest dropped past a
// cap, and are gone if the relay restarts before the bridge collects them (it asks every few seconds).

import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The most one request may carry, how many lines one pull returns, and how much waits before the oldest goes. */
export const LIMITS = { request: 1024 * 1024, pull: 500, lines: 20_000, bytes: 32 * 1024 * 1024 } as const;

export interface RelayOptions {
  writeToken: string;
  readToken: string;
}

const PROVIDER = /^[a-z][a-z0-9-]{0,30}$/;

export function createRelay(o: RelayOptions): Server {
  /** tells the bridge when the relay restarted, so it starts counting again */
  const epoch = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const held: { seq: number; text: string }[] = [];
  let seq = 0;
  let bytes = 0;

  const allowed = (req: IncomingMessage, token: string): boolean => {
    const given = Buffer.from(String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
    const want = Buffer.from(token);
    return given.length === want.length && timingSafeEqual(given, want);
  };

  return createServer(async (req, res) => {
    const end = (status: number, body = "", type = "text/plain; charset=utf-8") => {
      res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
      res.end(body);
    };
    try {
      const url = new URL(req.url ?? "/", "http://relay");
      if (req.method === "GET" && url.pathname === "/health") return end(200, "ok");

      if (req.method === "POST" && url.pathname === "/ingest") {
        if (!allowed(req, o.writeToken)) return end(401, "Missing or invalid token.");
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > LIMITS.request) return end(413, "Too much in one request.");
        }
        // behind a proxy, the first forwarded address is the sender's
        const from =
          String(req.headers["x-forwarded-for"] ?? "")
            .split(",")[0]
            ?.trim() ||
          req.socket.remoteAddress ||
          "elsewhere";
        let taken = 0;
        for (const text of body.split("\n")) {
          if (!text.trim()) continue;
          let line: { provider?: unknown; payload?: unknown; host?: unknown };
          try {
            line = JSON.parse(text);
          } catch {
            continue;
          }
          // a hook line names a provider and carries its payload; anything else is left out
          if (!line || typeof line.provider !== "string" || !PROVIDER.test(line.provider)) continue;
          if (!line.payload || typeof line.payload !== "object") continue;
          // every line says which machine it came from: the bridge must not look for the session in its own folders
          const out = JSON.stringify({ ...line, host: typeof line.host === "string" && line.host ? line.host : from });
          held.push({ seq: ++seq, text: out });
          bytes += out.length;
          taken++;
        }
        while (held.length > LIMITS.lines || bytes > LIMITS.bytes) bytes -= held.shift()?.text.length ?? 0;
        return end(taken ? 204 : 400, taken ? "" : "No hook lines in the request.");
      }

      if (req.method === "GET" && url.pathname === "/pull") {
        if (!allowed(req, o.readToken)) return end(401, "Missing or invalid token.");
        // a count from before this relay started means nothing to it: such a bridge is given everything held
        const after = url.searchParams.get("epoch") === epoch ? Number(url.searchParams.get("after")) || 0 : 0;
        const lines = held.filter((l) => l.seq > after).slice(0, LIMITS.pull);
        // what the bridge has collected is done with
        while (held.length && (held[0]?.seq ?? 0) <= after) bytes -= held.shift()?.text.length ?? 0;
        return end(
          200,
          JSON.stringify({ epoch, next: lines.at(-1)?.seq ?? after, lines: lines.map((l) => l.text) }),
          "application/json",
        );
      }
      return end(404, "Not found.");
    } catch {
      if (!res.headersSent) end(500, "Could not do that.");
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ARGUS_WRITE_TOKEN: writeToken, ARGUS_READ_TOKEN: readToken, PORT } = process.env;
  // short tokens would be guessable on an address anyone can reach
  if (!writeToken || !readToken || writeToken.length < 32 || readToken.length < 32 || writeToken === readToken) {
    console.error("Set ARGUS_WRITE_TOKEN and ARGUS_READ_TOKEN to two different secrets of 32 characters or more.");
    process.exit(1);
  }
  const port = Number(PORT) || 8791;
  createRelay({ writeToken, readToken }).listen(port, "0.0.0.0", () => console.log(`Argus relay listening on ${port}`));
}
