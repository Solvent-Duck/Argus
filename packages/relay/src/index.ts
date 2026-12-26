#!/usr/bin/env node
// The Argus relay: a place on the public internet where agents the bridge cannot be reached from (cloud sandboxes,
// machines on other networks) leave their hook lines, and from which the bridge, which stays on the user's own
// machine, collects them. It also carries the way back: what a person answered in Argus to a request one of those
// agents waits on (`asks.ts`). It is deployed on its own (nothing here imports the rest of Argus) and holds no state
// beyond the lines not yet collected and the requests open now.
//
//   POST /ingest        Bearer <write token>   hook lines, one a line: what `hook.ts` sends when given a URL
//   GET  /pull?after=N&epoch=E  Bearer <read token>    the lines after N, for the bridge (E: the run N counts in)
//        ...&watching=1             the person has Argus in front of them; the reply lists the requests open now
//   POST|GET|DELETE /asks/<id>    Bearer <write token>   an agent's hook, waiting for the answer to its request
//   POST /asks/<id>/answer        Bearer <read token>    that answer, from the bridge: 204 once the hook has it
//   GET  /health                               "ok"
//
// Two tokens, so what the agents carry cannot read anything back: an agent's environment holds the write token,
// which can only add lines and wait for answers; only the bridge holds the read token, and only that can answer, so
// no agent can approve its own request. Lines wait until the bridge collects them, the
// oldest dropped past a cap. Given a folder (`ARGUS_RELAY_DATA`, a volume where it is deployed), they wait on disk
// as well, so a restart or a new deployment loses none; without one they wait in memory only.

import { timingSafeEqual } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ASK_ID, type ASK_MS, Asks } from "./asks.ts";

/** The most one request may carry, how many lines one pull returns, and how much waits before the oldest goes. */
export const LIMITS = { request: 1024 * 1024, pull: 500, lines: 20_000, bytes: 32 * 1024 * 1024 } as const;

export interface RelayOptions {
  writeToken: string;
  readToken: string;
  /** a folder to keep uncollected lines in, so they outlive a restart */
  dataDir?: string;
  /** other waiting times for requests, for tests */
  askMs?: Partial<typeof ASK_MS>;
}

/** A bridge that said someone is watching is believed this long; it collects every few seconds. */
const WATCHING_MS = 15_000;

const PROVIDER = /^[a-z][a-z0-9-]{0,30}$/;

export function createRelay(o: RelayOptions): Server {
  /** which count the numbers belong to: a relay that lost its lines starts a new one, and so must the bridge */
  let epoch = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let held: { seq: number; text: string }[] = [];
  let seq = 0;
  let bytes = 0;
  let watchedAt = 0;
  const asks = new Asks(() => Date.now() - watchedAt < WATCHING_MS, o.askMs);

  // On disk: a first line naming the count and how far it had got, then a line per line held. Collected lines stay
  // in the file until enough of it is dead, then it is written again without them.
  const file = o.dataDir ? join(o.dataDir, "lines.jsonl") : "";
  let dead = 0;
  const rewrite = () => {
    if (!file) return;
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, [{ epoch, seq }, ...held].map((l) => `${JSON.stringify(l)}\n`).join(""), { mode: 0o600 });
    renameSync(tmp, file);
    dead = 0;
  };
  const drop = (n: number) => {
    if (!n) return;
    for (const l of held.splice(0, n)) bytes -= l.text.length;
    dead += n;
    if (dead > 1000 || !held.length) rewrite();
  };
  if (o.dataDir) {
    mkdirSync(o.dataDir, { recursive: true, mode: 0o700 });
    try {
      const [first = "", ...rest] = readFileSync(file, "utf8").split("\n");
      const head = JSON.parse(first) as { epoch: string; seq: number };
      const lines = rest.flatMap((l) => {
        try {
          return [JSON.parse(l) as { seq: number; text: string }];
        } catch {
          return []; // the last line, cut short by a crash, or empty
        }
      });
      epoch = head.epoch;
      held = lines;
      seq = Math.max(head.seq, ...lines.slice(-1).map((l) => l.seq));
      bytes = lines.reduce((n, l) => n + l.text.length, 0);
    } catch {
      // nothing kept yet, or a file that cannot be read: a new count
    }
    rewrite();
  }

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
        const fresh: typeof held = [];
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
          fresh.push({ seq: ++seq, text: out });
          bytes += out.length;
        }
        if (!fresh.length) return end(400, "No hook lines in the request.");
        held.push(...fresh);
        if (file) appendFileSync(file, fresh.map((l) => `${JSON.stringify(l)}\n`).join(""));
        let over = Math.max(0, held.length - LIMITS.lines);
        let left = bytes - held.slice(0, over).reduce((n, l) => n + l.text.length, 0);
        while (left > LIMITS.bytes && over < held.length) left -= held[over++]?.text.length ?? 0;
        drop(over);
        return end(204);
      }

      if (req.method === "GET" && url.pathname === "/pull") {
        if (!allowed(req, o.readToken)) return end(401, "Missing or invalid token.");
        // a count from before this relay started means nothing to it: such a bridge is given everything held
        const after = url.searchParams.get("epoch") === epoch ? Number(url.searchParams.get("after")) || 0 : 0;
        watchedAt = url.searchParams.get("watching") === "1" ? Date.now() : 0;
        const lines = held.filter((l) => l.seq > after).slice(0, LIMITS.pull);
        // what the bridge has collected is done with
        const kept = held.findIndex((l) => l.seq > after);
        drop(kept < 0 ? held.length : kept);
        return end(
          200,
          JSON.stringify({
            epoch,
            next: lines.at(-1)?.seq ?? after,
            lines: lines.map((l) => l.text),
            asks: asks.list(),
          }),
          "application/json",
        );
      }

      const [, asked, answering] = /^\/asks\/([^/]+)(\/answer)?$/.exec(url.pathname) ?? [];
      if (asked && ASK_ID.test(asked)) {
        // two sides, two tokens: an agent's can only wait for an answer, the bridge's can only give one
        if (!allowed(req, answering ? o.readToken : o.writeToken)) return end(401, "Missing or invalid token.");
        if (!answering && (await asks.serve(req, res, url.pathname))) return;
        if (answering && req.method === "POST") {
          let body = "";
          for await (const chunk of req) {
            body += chunk;
            if (body.length > LIMITS.request) return end(413, "Too much in one request.");
          }
          let answer: unknown;
          try {
            answer = JSON.parse(body);
          } catch {
            // said below
          }
          if (!answer || typeof answer !== "object") return end(400, "That is not an answer.");
          return (await asks.give(asked, JSON.stringify(answer))) ? end(204) : end(409, "It no longer waits for that.");
        }
      }
      return end(404, "Not found.");
    } catch {
      if (!res.headersSent) end(500, "Could not do that.");
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ARGUS_WRITE_TOKEN: writeToken, ARGUS_READ_TOKEN: readToken, ARGUS_RELAY_DATA: dataDir, PORT } = process.env;
  // short tokens would be guessable on an address anyone can reach
  if (!writeToken || !readToken || writeToken.length < 32 || readToken.length < 32 || writeToken === readToken) {
    console.error("Set ARGUS_WRITE_TOKEN and ARGUS_READ_TOKEN to two different secrets of 32 characters or more.");
    process.exit(1);
  }
  const port = Number(PORT) || 8791;
  createRelay({ writeToken, readToken, ...(dataDir ? { dataDir } : {}) }).listen(port, "0.0.0.0", () =>
    console.log(`Argus relay listening on ${port}, keeping lines ${dataDir ? `in ${dataDir}` : "in memory only"}`),
  );
}
