// HTTP surface.
//   GET  /api/health                         runtime info, active session
//   GET  /api/token                          per-process token required on every POST (same-origin pages only)
//   GET  /api/events                         SSE: session lifecycle (which session is active, its status), fleet ticks
//   GET  /api/sessions/:id/events            SSE: one session's events (open here, or watched); resumes after Last-Event-ID
//   POST /api/sessions                       {prompt, attachments?, model?, permissionMode?, effort?, cwd?,
//                                             roster?, task?, parent?, background?}   start a session
//   POST /api/sessions/:id/messages          {text, priority?, attachments?}   send a turn
//   POST /api/sessions/:id/interrupt                             stop the current turn
//   POST /api/sessions/:id/tasks/:taskId/stop {agent?}           stop a sub-agent or background task
//   GET  /api/sessions                                           recorded sessions, newest first
//   POST /api/sessions/:id/resume, /fork                         pick a recorded session up again, or branch it
//   POST /api/sessions/:id/meta              {title?, tags?}     rename or tag
//   DELETE /api/sessions/:id                                     delete its recording and work folder
//   POST /api/sessions/:id/close                                 end the session
//   POST /api/sessions/:id/controls/:cid     {response}          answer a permission prompt, question, plan...
//   POST /api/sessions/:id/queue/:qid/cancel                     withdraw a held message
//   POST /api/sessions/:id/settings          {permissionMode?, model?}
//   GET  /api/sessions/:id/models                                models the session can switch to
//   POST /api/attachments                    raw file body, x-filename header    stage an upload
//   GET  /api/attachments/:id                                    a staged upload (images and PDFs inline)
//   GET  /api/recordings, /api/recordings/:name[?embed=1]        recorded sessions; embed inlines attachments under 1 MB
//   GET/POST /api/sessions/:id/agents        the roster; add {libraryId} or {profile}
//   PUT/DELETE /api/sessions/:id/agents/:a   edit or remove an agent; POST …/:a/save saves it to the library
//   GET/POST /api/agents, PUT/DELETE /api/agents/:id             the agent library
//   GET  /api/providers                                          who an agent can run as (Claude, and ACP agents)
//   GET  /api/file?session=&path=                               the text of a file a session read or wrote
//   GET  /api/canvas?at=&find=&page=                            the canvas as text
//   POST /api/navigator                      {text, view, fresh?}         ask the navigator; its answer as JSON lines
//   POST /api/watching                       a page is in front of someone; it says so every few seconds
//   GET  /*                                                      the built web app

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { extname, isAbsolute, join, normalize, sep } from "node:path";
import type { EffortLevel, PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { type AgentEvent, type AgentProfile, type ControlResponse, isAsk } from "@argus/core";
import { z } from "zod";
import { AttachmentStore } from "./attachments.ts";
import type { Config } from "./config.ts";
import { ControlResponseSchema } from "./control/schema.ts";
import { readCommit, readHistory } from "./git.ts";
import { Linear } from "./linear.ts";
import { Navigator, readCanvas, sdkBrain, ticketsOf, type WorldSource, wordBrain } from "./navigator.ts";
import { AGENT_ID, fieldsOf, ProfileFields } from "./runtime/library.ts";
import type { SessionManager, SessionSettings } from "./runtime/manager.ts";
import { readDoc, readTrail } from "./runtime/sessions.ts";
import { sharedRepositories } from "./share.ts";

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
function controlResponse(v: unknown): ControlResponse {
  const parsed = ControlResponseSchema.safeParse(v);
  if (!parsed.success) throw new HttpError(400, "That answer is not valid for this request.");
  return parsed.data;
}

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

const stripUndefined = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** What the page says it shows: addresses. */
const Address = z.string().max(2000);
const CanvasViewSchema = z.object({ at: Address, looked: Address.optional(), seen: z.array(Address).max(500) });

export interface Bridge {
  server: Server;
  token: string;
}

export function createBridge(cfg: Config, sessions: SessionManager): Bridge {
  const attachments = new AttachmentStore(join(cfg.runsDir, "uploads"));
  const linear = new Linear(cfg.linearKey, cfg.linearFile);
  const world: WorldSource = {
    list: () => sessions.list(),
    live: (id) => (sessions.get(id) ?? sessions.inbox.get(id))?.events,
    runsDir: cfg.runsDir,
    linear,
  };
  const navigator = new Navigator(
    cfg.runtime === "fake" ? wordBrain : sdkBrain(cfg.navigatorModel, cfg.claudePath),
    () => readCanvas(world),
  );
  const token = randomBytes(24).toString("base64url");
  const tokenBuf = Buffer.from(token);
  const lifecycleClients = new Set<ServerResponse>();
  sessions.onLifecycle((ev) => {
    for (const c of lifecycleClients) sse(c, ev);
  });
  // many sessions reporting at once still mean one reason to read the fleet again: at most one tick a second
  let fleetTick: ReturnType<typeof setTimeout> | null = null;
  sessions.onFleet(() => {
    fleetTick ??= setTimeout(() => {
      fleetTick = null;
      for (const c of lifecycleClients) sse(c, { type: "argus", subtype: "fleet" });
    }, 1000);
    fleetTick.unref?.();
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
  /** A session's new name and tags: plain text, trimmed and bounded. */
  function metaFrom(body: Record<string, unknown>): { title?: string; tags?: string[] } {
    const out: { title?: string; tags?: string[] } = {};
    if (body.title !== undefined) {
      if (typeof body.title !== "string" || body.title.length > 200) throw new HttpError(400, "Bad title.");
      out.title = body.title.replace(/\s+/g, " ").trim();
    }
    if (body.tags !== undefined) {
      if (
        !Array.isArray(body.tags) ||
        body.tags.length > 12 ||
        body.tags.some((t) => typeof t !== "string" || t.length > 40)
      )
        throw new HttpError(400, "Tags must be up to 12 short strings.");
      out.tags = [...new Set((body.tags as string[]).map((t) => t.trim()).filter(Boolean))];
    }
    if (!Object.keys(out).length) throw new HttpError(400, "Nothing to change.");
    return out;
  }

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

  /** A folder for a session to work in: a full path (or one under `~`) to a directory that exists. */
  function folderFrom(v: unknown): string {
    if (typeof v !== "string" || !v.trim() || v.length > 1000) throw new HttpError(400, "Give the folder's full path.");
    const path = normalize(v.trim().replace(/^~(?=$|[/\\])/, homedir()));
    if (!isAbsolute(path)) throw new HttpError(400, "Give the folder's full path, starting from / or ~.");
    if (!existsSync(path) || !statSync(path).isDirectory()) throw new HttpError(400, `There is no folder at ${path}.`);
    return path.length > 1 ? path.replace(/[/\\]+$/, "") : path;
  }

  /** The task a session is for, as `ARGUS_TASK` says it for one started elsewhere. */
  function labelFrom(v: unknown): string {
    const label = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
    if (!label || label.length > 200) throw new HttpError(400, "A task needs a name of up to 200 characters.");
    return label;
  }
  function parentFrom(v: unknown): string {
    if (typeof v !== "string" || !/^[\w.-]{1,120}$/.test(v)) throw new HttpError(400, "Unknown parent session.");
    return v;
  }

  /** An agent id from a request, or undefined when absent. */
  function agentParam(v: unknown): string | undefined {
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string" || !AGENT_ID.test(v)) throw new HttpError(400, "Unknown agent.");
    return v;
  }
  function rosterFrom(v: unknown) {
    if (!Array.isArray(v) || !v.length || v.length > 8) throw new HttpError(400, "A session needs 1 to 8 agents.");
    return v.map((p) => {
      const o = (p ?? {}) as Record<string, unknown>;
      const fields = ProfileFields.safeParse(fieldsOf(o));
      if (!fields.success) throw new HttpError(400, "One of the agent definitions is not valid.");
      return {
        ...fields.data,
        ...(typeof o.libraryId === "string" && AGENT_ID.test(o.libraryId) ? { libraryId: o.libraryId } : {}),
      };
    });
  }
  function agentIds(v: unknown): string[] {
    if (!Array.isArray(v) || v.length > 8) throw new HttpError(400, "Pick at most 8 agents.");
    return v.map((x) => agentParam(x) ?? "");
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
      /^\/api\/sessions\/([\w.-]+)(?:\/(events|messages|interrupt|close|settings|models|agents|resume|fork|meta|controls\/([a-z0-9-]+\.c\d+|ask-\d+-[0-9a-f]+)|queue\/([a-z0-9-]+\.q\d+)\/cancel|tasks\/([\w-]{1,80})\/stop))?$/.exec(
        path,
      );
    const am = /^\/api\/sessions\/([\w.-]+)\/agents\/([a-z0-9-]+)(\/save)?$/.exec(path);
    const lib = /^\/api\/agents(?:\/([a-z0-9-]+))?$/.exec(path);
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
          shares: sharedRepositories(cfg.argusHome),
          linear: !!cfg.linearKey,
          active: a ? { id: a.id, state: a.status } : null,
          open: sessions.openIds(),
        });
      }
      if (req.method === "GET" && path === "/api/token") {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        return res.end(JSON.stringify({ token }));
      }
      if (req.method === "GET" && path === "/api/events") {
        openSse(req, res, () => lifecycleClients.delete(res));
        const a = sessions.active;
        if (a) sse(res, { type: "argus", subtype: "session", id: a.id, state: a.status, active: true });
        lifecycleClients.add(res);
        return;
      }
      if (req.method === "POST" && path === "/api/watching") {
        checkWrite(req);
        sessions.inbox.watched();
        return json(res, 200, { ok: true });
      }
      if (req.method === "GET" && path === "/api/providers") return json(res, 200, sessions.providers.list());
      if (req.method === "GET" && path === "/api/sessions") return json(res, 200, sessions.list());
      if (req.method === "GET" && (path === "/api/history" || path === "/api/commit")) {
        // only repositories a session on this machine worked in: the page cannot point git at any other folder
        const repo = url.searchParams.get("repo") ?? "";
        if (!sessions.list().some((s) => s.repo === repo && !s.host)) throw new HttpError(404, "No such repository.");
        const found =
          path === "/api/history" ? await readHistory(repo) : await readCommit(repo, url.searchParams.get("sha") ?? "");
        if (!found) throw new HttpError(404, "Git has nothing to show for that.");
        return json(res, 200, found);
      }
      if (req.method === "GET" && path === "/api/file") {
        const s = sessions.list().find((x) => x.id === url.searchParams.get("session"));
        const found = s && readDoc(s, url.searchParams.get("path") ?? "");
        if (found === undefined || found === null) throw new HttpError(404, "No such file.");
        return json(res, 200, { text: found });
      }
      if (req.method === "GET" && path === "/api/tickets") {
        const repo = url.searchParams.get("repo") ?? "";
        const here = sessions.list().filter((s) => s.repo === repo && !s.host);
        if (!here.length) throw new HttpError(404, "No such repository.");
        return json(res, 200, await ticketsOf(linear, repo, here));
      }
      if (req.method === "GET" && path === "/api/canvas") {
        // the canvas as text: `at` an address, or `find` words, `page` by page
        const q = (name: string) => url.searchParams.get(name) ?? "";
        const page = Number(q("page")) || 1;
        const canvas = readCanvas(world);
        return text(
          res,
          200,
          q("find") ? await canvas.find(q("find"), q("at") || "all", page) : await canvas.look(q("at") || "all", page),
        );
      }
      if (req.method === "POST" && path === "/api/navigator") {
        checkWrite(req);
        const body = await readJson(req);
        const message = promptFrom(body, "text");
        const view = CanvasViewSchema.safeParse(body.view);
        if (!view.success) throw new HttpError(400, "Say what the canvas shows.");
        const gone = new AbortController();
        res.on("close", () => gone.abort());
        res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-cache" });
        const { looked, ...rest } = view.data;
        await navigator.ask(
          message,
          { ...rest, ...(looked ? { looked } : {}) },
          body.fresh === true,
          (ev) => !gone.signal.aborted && res.write(`${JSON.stringify(ev)}\n`),
          gone.signal,
        );
        return res.end();
      }
      if (req.method === "GET" && path === "/api/trail") {
        const name = `${url.searchParams.get("id") ?? ""}.jsonl`;
        const file = join(cfg.runsDir, name);
        if (!safeRunName(name) || !existsSync(file)) throw new HttpError(404, "No such session.");
        return json(res, 200, readTrail(file));
      }
      if (req.method === "POST" && path === "/api/sessions") {
        checkWrite(req);
        const body = await readJson(req);
        const agents = body.agents === undefined ? undefined : agentIds(body.agents);
        const roster = body.roster === undefined ? undefined : rosterFrom(body.roster);
        const nobody = roster?.find((a) => a.provider && !sessions.providers.has(a.provider));
        if (nobody) throw new HttpError(400, `Argus does not know an agent called "${nobody.provider}".`);
        const s = sessions.create(
          promptFrom(body, "prompt"),
          settingsFrom(body),
          attachments.resolve(body.attachments),
          {
            ...(agents ? { agents } : {}),
            ...(roster ? { roster } : {}),
            ...(agentParam(body.agent) ? { to: agentParam(body.agent) } : {}),
            ...(body.cwd === undefined ? {} : { cwd: folderFrom(body.cwd) }),
            ...(body.task === undefined ? {} : { task: labelFrom(body.task) }),
            ...(body.parent === undefined ? {} : { parent: parentFrom(body.parent) }),
            background: body.background === true,
          },
        );
        return json(res, 200, { id: s.id });
      }
      if (m) {
        const [, id = "", action, controlId, queueId, taskId] = m;
        if (req.method === "GET" && action === "models")
          return json(res, 200, await session(id).supportedModels(agentParam(url.searchParams.get("agent"))));
        if (req.method === "GET" && action === "agents") return json(res, 200, session(id).agents());
        if (req.method === "GET" && action === "events") {
          // a session open here, or one started elsewhere that is only watched
          const s = sessions.get(id) ?? sessions.inbox.get(id);
          if (!s) throw new HttpError(404, "No such session.");
          const after = Number(req.headers["last-event-id"] ?? url.searchParams.get("after") ?? 0) || 0;
          openSse(req, res, () => off());
          for (const ev of s.events) if ((ev.seq ?? 0) > after) sse(res, ev);
          const off = s.onEvent((ev) => sse(res, ev));
          return;
        }
        if (req.method === "DELETE" && !action) {
          checkToken(req);
          sessions.delete(id);
          return json(res, 200, { ok: true });
        }
        if (req.method === "POST" && (action === "resume" || action === "fork" || action === "meta")) {
          checkWrite(req);
          const body = await readJson(req);
          if (action === "meta") {
            sessions.setMeta(id, metaFrom(body));
            return json(res, 200, { ok: true });
          }
          const ws = action === "resume" ? sessions.resume(id) : sessions.fork(id);
          return json(res, 200, { id: ws.id, status: ws.status });
        }
        if (req.method === "POST" && controlId && isAsk(controlId)) {
          // a session started elsewhere, whose hook waits for this
          checkWrite(req);
          const response = controlResponse((await readJson(req)).response);
          if (!(await sessions.inbox.answer(id, controlId, response)))
            throw new HttpError(409, "It no longer waits for that: it was answered where it runs, or stopped.");
          return json(res, 200, { ok: true });
        }
        if (req.method === "POST") {
          checkWrite(req);
          const s = session(id);
          const body = await readJson(req);
          if (action === "messages") {
            const priority = body.priority === "now" ? "now" : "next";
            return json(
              res,
              200,
              s.send(
                promptFrom(body, "text"),
                priority,
                attachments.resolve(body.attachments),
                agentParam(body.agent) ?? s.lead,
              ),
            );
          }
          if (taskId) {
            await s.stopTask(taskId, agentParam(body.agent) ?? s.lead);
            return json(res, 200, { ok: true });
          }
          if (action === "interrupt") {
            await s.interrupt(agentParam(body.agent));
            return json(res, 200, { ok: true });
          }
          if (action === "close") {
            s.close();
            return json(res, 200, { ok: true });
          }
          if (action === "settings") {
            const v = settingsFrom(body);
            const agent = agentParam(body.agent) ?? s.lead;
            if (v.permissionMode) await s.setPermissionMode(v.permissionMode, agent);
            if (v.model) await s.setModel(v.model, agent);
            return json(res, 200, { ok: true });
          }
          if (action === "agents") {
            // add from the library, or a new agent defined inline
            if (typeof body.libraryId === "string") {
              const a = sessions.library.get(body.libraryId);
              if (!a) throw new HttpError(404, "No such agent in the library.");
              return json(res, 200, s.addAgent({ ...a, libraryId: a.id }));
            }
            const fields = ProfileFields.safeParse(body.profile);
            if (!fields.success) throw new HttpError(400, "That agent definition is not valid.");
            return json(res, 200, s.addAgent(fields.data));
          }
          if (queueId) {
            if (!s.cancelQueued(queueId)) throw new HttpError(409, "That message was already sent.");
            return json(res, 200, { ok: true });
          }
          if (controlId) {
            if (!s.respond(controlId, controlResponse(body.response)))
              throw new HttpError(409, "That request was already answered or withdrawn.");
            return json(res, 200, { ok: true });
          }
        }
      }
      if (am) {
        const [, id = "", agentId = "", save] = am;
        const s = session(id);
        checkWrite(req);
        if (req.method === "DELETE") {
          s.removeAgent(agentId);
          return json(res, 200, { ok: true });
        }
        if (req.method === "PUT") {
          const patch = ProfileFields.partial().safeParse(await readJson(req));
          if (!patch.success) throw new HttpError(400, "Those agent settings are not valid.");
          return json(res, 200, await s.updateAgent(agentId, stripUndefined(patch.data)));
        }
        if (req.method === "POST" && save) {
          // save this session's version of the agent to the library, creating or updating its entry
          const a = s.agent(agentId);
          if (!a) throw new HttpError(404, "No such agent in this session.");
          const fields = ProfileFields.parse(fieldsOf(a as AgentProfile & Record<string, unknown>));
          const libraryId = a.libraryId;
          const saved = (libraryId && sessions.library.update(libraryId, fields)) || sessions.library.create(fields);
          await s.updateAgent(agentId, { libraryId: saved.id });
          return json(res, 200, saved);
        }
      }
      if (lib) {
        const libId = lib[1];
        if (req.method === "GET" && !libId) return json(res, 200, sessions.library.list());
        checkWrite(req);
        if (req.method === "POST" && !libId) {
          const fields = ProfileFields.safeParse(await readJson(req));
          if (!fields.success) throw new HttpError(400, "That agent definition is not valid.");
          return json(res, 200, sessions.library.create(fields.data));
        }
        if (req.method === "PUT" && libId) {
          const patch = ProfileFields.partial().safeParse(await readJson(req));
          if (!patch.success) throw new HttpError(400, "Those agent settings are not valid.");
          const a = sessions.library.update(libId, stripUndefined(patch.data));
          if (!a) throw new HttpError(404, "No such agent in the library.");
          return json(res, 200, a);
        }
        if (req.method === "DELETE" && libId) {
          if (!sessions.library.remove(libId)) throw new HttpError(404, "No such agent in the library.");
          return json(res, 200, { ok: true });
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
