// HTTP surface.
//   GET  /api/health                         runtime info, active session
//   GET  /api/token                          per-process token required on every POST (same-origin pages only)
//   GET  /api/events                         SSE: session lifecycle (which session is active, its status)
//   GET  /api/sessions/:id/events            SSE: one session's events; resumes after Last-Event-ID
//   POST /api/sessions                       {prompt, attachments?, model?, permissionMode?, effort?}   start a session
//   POST /api/sessions/:id/messages          {text, priority?, attachments?}   send a turn
//   POST /api/sessions/:id/interrupt                             stop the current turn
//   POST /api/sessions/:id/close                                 end the session
//   POST /api/sessions/:id/controls/:cid     {response}          answer a permission prompt, question, plan...
//   POST /api/sessions/:id/queue/:qid/cancel                     withdraw a held message
//   POST /api/sessions/:id/settings          {permissionMode?, model?}
//   GET  /api/sessions/:id/models                                models the session can switch to
//   POST /api/attachments                    raw file body, x-filename header    stage an upload
//   GET  /api/attachments/:id                                    a staged upload (images and PDFs inline)
//   GET  /api/recordings, /api/recordings/:name[?embed=1]        recorded sessions; embed inlines attachments under 1 MB
//   GET  /*                                                      the built web app

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import type { EffortLevel, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@argus/core";
import { AttachmentStore } from "./attachments.ts";
import type { Config } from "./config.ts";
import { ControlResponseSchema } from "./control/schema.ts";
import type { SessionManager, SessionSettings } from "./runtime/manager.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".map": "application/json",
  ".woff2": "font/woff2",
  ".jsonl": "application/x-ndjson",
};

const MODES: PermissionMode[] = ["default", "acceptEdits", "plan", "auto", "dontAsk"];
const EFFORTS: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

export const safeRunName = (n: string) => /^[\w.-]+\.jsonl$/.test(n) && !n.includes("..");

/** Rejects requests a web page on another origin could forge (CSRF) or reach via DNS rebinding. */
export function isTrustedRequest(req: IncomingMessage): boolean {
  // Any local port is fine: the Vite dev server proxies with its own host header.
  if (!LOCAL_HOST.test(req.headers.host ?? "")) return false;
  const origin = req.headers.origin;
  if (origin && !LOCAL_ORIGIN.test(origin)) return false;
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return false;
  return true;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const EMBED_LIMIT = 1024 * 1024;

/** Inlines staged attachments under 1 MB into a recording's turn events, so it replays with them elsewhere. */
export function embedAttachments(jsonl: string, store: AttachmentStore): string {
  return jsonl
    .split("\n")
    .map((line) => {
      if (!line.includes('"attachments"')) return line;
      try {
        const ev = JSON.parse(line);
        if (ev.type !== "argus" || !Array.isArray(ev.attachments)) return line;
        ev.attachments = ev.attachments.map((a: { id: string; bytes: number }) => {
          const stored = a.bytes <= EMBED_LIMIT ? store.get(a.id) : null;
          return stored ? { ...a, data: readFileSync(stored.file).toString("base64") } : a;
        });
        return JSON.stringify(ev);
      } catch {
        return line;
      }
    })
    .join("\n");
}

export interface Bridge {
  server: Server;
  token: string;
}

export function createBridge(cfg: Config, sessions: SessionManager): Bridge {
  const attachments = new AttachmentStore(join(cfg.runsDir, "uploads"));
  const token = randomBytes(24).toString("base64url");
  const tokenBuf = Buffer.from(token);
  const lifecycleClients = new Set<ServerResponse>();
  sessions.onLifecycle((ev) => {
    for (const c of lifecycleClients) sse(c, ev);
  });

  const sse = (res: ServerResponse, ev: AgentEvent) =>
    res.write(`${typeof ev.seq === "number" ? `id: ${ev.seq}\n` : ""}data: ${JSON.stringify(ev)}\n\n`);
  const openSse = (req: IncomingMessage, res: ServerResponse, onClose: () => void) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write("retry: 1500\n: connected\n\n");
    const ping = setInterval(() => res.write(": ping\n\n"), 15000);
    req.on("close", () => {
      clearInterval(ping);
      onClose();
    });
  };
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const text = (res: ServerResponse, status: number, body: string) => {
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
    res.end(body);
  };

  function checkWrite(req: IncomingMessage): void {
    // JSON only: cross-origin pages cannot send it without a preflight, which this server never answers.
    if (!String(req.headers["content-type"] ?? "").startsWith("application/json"))
      throw new HttpError(415, "Send JSON.");
    checkToken(req);
  }

  /** The custom token header alone also forces a preflight, so raw uploads only need this. */
  function checkToken(req: IncomingMessage): void {
    const given = Buffer.from(String(req.headers["x-argus-token"] ?? ""));
    if (given.length !== tokenBuf.length || !timingSafeEqual(given, tokenBuf))
      throw new HttpError(403, "Missing or invalid token.");
  }

  async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > limit) throw new HttpError(413, "Request too large.");
    }
    let v: unknown;
    try {
      v = JSON.parse(body || "{}");
    } catch {
      throw new HttpError(400, "That is not valid JSON.");
    }
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  }

  const promptFrom = (body: Record<string, unknown>, key: string) => {
    const p = String(body[key] ?? "").trim();
    if (!p) throw new HttpError(400, "Write a message first.");
    if (p.length > 20000) throw new HttpError(400, "That message is too long.");
    return p;
  };

  /** Session settings from a request body. Never accepts bypassPermissions from the UI. */
  function settingsFrom(body: Record<string, unknown>): SessionSettings {
    const out: SessionSettings = {};
    if (body.permissionMode !== undefined) {
      if (!MODES.includes(body.permissionMode as PermissionMode)) throw new HttpError(400, "Unknown permission mode.");
      out.permissionMode = body.permissionMode as PermissionMode;
    }
    if (body.model !== undefined) {
      if (typeof body.model !== "string" || !/^[\w.:[\]-]{1,100}$/.test(body.model))
        throw new HttpError(400, "Unknown model.");
      out.model = body.model;
    }
    if (body.effort !== undefined) {
      if (!EFFORTS.includes(body.effort as EffortLevel)) throw new HttpError(400, "Unknown effort level.");
      out.effort = body.effort as EffortLevel;
    }
    return out;
  }

  function session(id: string) {
    const s = sessions.get(id);
    if (!s) throw new HttpError(404, "No such session.");
    return s;
  }

  function serveStatic(pathname: string, res: ServerResponse): boolean {
    if (!existsSync(cfg.webDist)) return false;
    const rel = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "");
    let file = join(cfg.webDist, rel);
    if (!file.startsWith(cfg.webDist + sep) && file !== cfg.webDist) return false;
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(cfg.webDist, "index.html"); // SPA fallback
    if (!existsSync(file)) return false;
    const immutable = file.includes(`${sep}assets${sep}`);
    res.writeHead(200, {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    });
    createReadStream(file).pipe(res);
    return true;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const m =
      /^\/api\/sessions\/([\w.-]+)(?:\/(events|messages|interrupt|close|settings|models|controls\/(c\d+)|queue\/(q\d+)\/cancel))?$/.exec(
        path,
      );
    try {
      if (!isTrustedRequest(req)) throw new HttpError(403, "Forbidden.");

      if (req.method === "GET" && path === "/api/health") {
        const a = sessions.active;
        return json(res, 200, {
          ok: true,
          runtime: sessions.runtimeName,
          stance: cfg.stanceOn,
          stanceModel: cfg.stanceModel,
          permissionMode: cfg.permissionMode,
          active: a ? { id: a.id, state: a.status } : null,
        });
      }
      if (req.method === "GET" && path === "/api/token") {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        return res.end(JSON.stringify({ token }));
      }
      if (req.method === "GET" && path === "/api/events") {
        openSse(req, res, () => lifecycleClients.delete(res));
        const a = sessions.active;
        if (a) sse(res, { type: "argus", subtype: "session", id: a.id, state: a.status });
        lifecycleClients.add(res);
        return;
      }
      if (req.method === "POST" && path === "/api/sessions") {
        checkWrite(req);
        const body = await readJson(req);
        const s = sessions.create(
          promptFrom(body, "prompt"),
          settingsFrom(body),
          attachments.resolve(body.attachments),
        );
        return json(res, 200, { id: s.id });
      }
      if (m) {
        const [, id = "", action, controlId, queueId] = m;
        if (req.method === "GET" && action === "models") return json(res, 200, await session(id).supportedModels());
        if (req.method === "GET" && action === "events") {
          const s = session(id);
          const after = Number(req.headers["last-event-id"] ?? url.searchParams.get("after") ?? 0) || 0;
          openSse(req, res, () => off());
          for (const ev of s.events) if ((ev.seq ?? 0) > after) sse(res, ev);
          const off = s.onEvent((ev) => sse(res, ev));
          return;
        }
        if (req.method === "POST") {
          checkWrite(req);
          const s = session(id);
          const body = await readJson(req);
          if (action === "messages") {
            const priority = body.priority === "now" ? "now" : "next";
            return json(res, 200, s.send(promptFrom(body, "text"), priority, attachments.resolve(body.attachments)));
          }
          if (action === "interrupt") {
            await s.interrupt();
            return json(res, 200, { ok: true });
          }
          if (action === "close") {
            s.close();
            return json(res, 200, { ok: true });
          }
          if (action === "settings") {
            const v = settingsFrom(body);
            if (v.permissionMode) await s.setPermissionMode(v.permissionMode);
            if (v.model) await s.setModel(v.model);
            return json(res, 200, { ok: true });
          }
          if (queueId) {
            if (!s.cancelQueued(queueId)) throw new HttpError(409, "That message was already sent.");
            return json(res, 200, { ok: true });
          }
          if (controlId) {
            const parsed = ControlResponseSchema.safeParse(body.response);
            if (!parsed.success) throw new HttpError(400, "That answer is not valid for this request.");
            if (!s.respond(controlId, parsed.data))
              throw new HttpError(409, "That request was already answered or withdrawn.");
            return json(res, 200, { ok: true });
          }
        }
      }
      if (req.method === "POST" && path === "/api/attachments") {
        checkToken(req);
        const raw = decodeURIComponent(String(req.headers["x-filename"] ?? ""));
        if (!raw) throw new HttpError(400, "Name the file in an x-filename header.");
        const { file, ...ref } = await attachments.save(req, raw);
        return json(res, 200, ref);
      }
      if (req.method === "GET" && path.startsWith("/api/attachments/")) {
        const a = attachments.get(path.slice("/api/attachments/".length));
        if (!a) throw new HttpError(404, "No such attachment.");
        const inline = a.kind === "image" || a.kind === "pdf";
        res.writeHead(200, {
          "content-type": inline ? a.mime : "application/octet-stream",
          "content-disposition": `${inline ? "inline" : "attachment"}; filename="${a.name.replace(/"/g, "")}"`,
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox; default-src 'none'",
          "cache-control": "private, max-age=3600",
        });
        return createReadStream(a.file).pipe(res);
      }
      if (req.method === "GET" && path === "/api/recordings") {
        const list = existsSync(cfg.runsDir)
          ? readdirSync(cfg.runsDir)
              .filter((n) => n.endsWith(".jsonl"))
              .sort()
              .reverse()
          : [];
        return json(res, 200, list);
      }
      if (req.method === "GET" && path.startsWith("/api/recordings/")) {
        const name = decodeURIComponent(path.slice("/api/recordings/".length));
        const file = join(cfg.runsDir, name);
        if (!safeRunName(name) || !existsSync(file)) throw new HttpError(404, "No such recording.");
        res.writeHead(200, { "content-type": MIME[".jsonl"] as string });
        const text = readFileSync(file, "utf8");
        return res.end(url.searchParams.get("embed") === "1" ? embedAttachments(text, attachments) : text);
      }
      if (req.method === "GET" && !path.startsWith("/api/") && serveStatic(path, res)) return;
      throw new HttpError(404, "Not found.");
    } catch (err) {
      const status = (err as { status?: number }).status ?? 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) text(res, status, (err as Error).message);
      else res.end();
    }
  });

  return { server, token };
}
