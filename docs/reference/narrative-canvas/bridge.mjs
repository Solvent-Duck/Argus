#!/usr/bin/env node
// Narrative Canvas bridge.
// Runs Claude Code headless, streams every event to the canvas over SSE, records each run,
// and (optionally) has a small model score each source against the claims the agent declares.
//
//   node bridge.mjs                     serve the canvas at http://localhost:8787
//   node bridge.mjs "your question"     serve and start a run right away
//
// Flags:  --port 8787   --allow-code (lets the agent run python3)   --allow-write (lets it write files)
//         --no-stance   --stance-model claude-haiku-5-5
// Env:    CLAUDE_BIN (default "claude"), ANTHROPIC_API_KEY (needed only for stance scoring)

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const ROOT = dirname(fileURLToPath(import.meta.url));
const RUNS = join(ROOT, "runs");
mkdirSync(join(RUNS, "work"), { recursive: true });

// ---------- args ----------
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt; };
const PORT = Number(opt("--port", process.env.PORT || 8787));
const ALLOW_CODE = flag("--allow-code");
const ALLOW_WRITE = flag("--allow-write");
const STANCE_MODEL = opt("--stance-model", "claude-haiku-5-5");
const STANCE_ON = !flag("--no-stance") && !!process.env.ANTHROPIC_API_KEY;
const CLAUDE_BIN = process.env.CLAUDE_BIN || "claude";
const firstPrompt = argv.filter((a, i) => !a.startsWith("--") && !["--port", "--stance-model"].includes(argv[i - 1])).join(" ").trim();

// The only nudge the agent gets: two rare markers. Everything else is read from the stream as-is.
const MARKERS = [
  "While you work, when you settle on a specific claim you will weigh sources against, write it on its own line as [[axis: <short claim>]].",
  "In your final answer, after the paragraph that uses a key figure, add a line [[fig: <label> | <value> | <source url, or tool:<tool_use id> if you computed it>]].",
  "Keep both rare: at most 4 axes and 6 figures. Do not mention these markers.",
].join(" ");

// ---------- run state ----------
let run = null;            // { id, start, events: [], file, child }
const clients = new Set();

function send(res, ev) { res.write(`data: ${JSON.stringify(ev)}\n\n`); }
function broadcast(ev) { for (const c of clients) send(c, ev); }
function emit(ev) {
  if (!run) return;
  ev._t = Date.now() - run.start;
  run.events.push(ev);
  appendFileSync(run.file, JSON.stringify(ev) + "\n");
  broadcast(ev);
  stance.observe(ev);
}

function startRun(prompt) {
  if (run && run.child && run.child.exitCode === null) throw new Error("A run is already in progress.");
  const id = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const work = join(RUNS, "work", id);
  mkdirSync(work, { recursive: true });
  run = { id, start: Date.now(), events: [], file: join(RUNS, `${id}.jsonl`), child: null, sawResult: false };
  writeFileSync(run.file, "");
  stance.reset();
  broadcast({ type: "canvas", subtype: "reset" });
  emit({ type: "canvas", subtype: "prompt", text: prompt });

  const allowed = ["WebSearch", "WebFetch", "Read", "Grep", "Glob"];
  if (ALLOW_CODE) allowed.push("Bash(python3:*)");
  if (ALLOW_WRITE) allowed.push("Write");
  const args = ["-p", prompt, "--output-format", "stream-json", "--verbose", "--append-system-prompt", MARKERS, "--allowedTools", allowed.join(",")];
  const child = spawn(CLAUDE_BIN, args, { cwd: work, env: process.env, shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] });
  run.child = child;
  const thisRun = run;
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (run !== thisRun) return;
    line = line.trim(); if (!line) return;
    let ev; try { ev = JSON.parse(line); } catch { return; }
    if (ev.type === "stream_event") return; // partial deltas are not needed
    if (ev.type === "result") thisRun.sawResult = true;
    emit(ev);
  });
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d; process.stderr.write(d); });
  child.on("error", (err) => { if (run === thisRun) emit({ type: "result", subtype: "error", is_error: true, result: `Could not start Claude Code (${CLAUDE_BIN}): ${err.message}` }); });
  child.on("close", (code) => {
    if (run !== thisRun || thisRun.sawResult) return;
    emit({ type: "result", subtype: "error", is_error: true, result: `Claude Code exited with code ${code}. ${stderr.trim().split("\n").slice(-2).join(" ")}` });
  });
  console.log(`run ${id}: ${prompt}`);
  return id;
}

// ---------- stance scoring (side model) ----------
const stance = (() => {
  let axes = [], texts = new Map(), fetchIds = new Map(), scored = new Set(), timer = null, busy = false;
  const AXIS_RE = /\[\[axis:\s*([^\]]+?)\s*\]\]/g;
  const textOf = (c) => typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p?.text ?? "").join("\n") : "";
  function reset() { axes = []; texts = new Map(); fetchIds = new Map(); scored = new Set(); clearTimeout(timer); }
  function observe(ev) {
    if (!STANCE_ON) return;
    for (const b of ev.message?.content || []) {
      if (ev.type === "assistant" && b.type === "text") for (const m of b.text.matchAll(AXIS_RE)) { const a = m[1].trim(); if (!axes.includes(a)) { axes.push(a); schedule(); } }
      if (ev.type === "assistant" && b.type === "tool_use" && (b.name === "WebFetch" || b.name === "Read")) fetchIds.set(b.id, b.name === "Read" ? "file:" + (b.input?.file_path || "") : b.input?.url);
      if (ev.type === "user" && b.type === "tool_result" && fetchIds.has(b.tool_use_id) && !b.is_error) { texts.set(fetchIds.get(b.tool_use_id), textOf(b.content).slice(0, 2000)); schedule(); }
    }
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(score, 700); }
  async function score() {
    if (busy) return schedule();
    const todo = [...texts.keys()].filter((u) => axes.some((a) => !scored.has(u + "\u0000" + a)));
    if (!todo.length || !axes.length) return;
    busy = true;
    const thisRun = run;
    try {
      const prompt = `You label sources for an analyst. For each source, say where it stands on each claim: "support", "dispute", "mixed" or "silent" (the source does not address it). Also name its origin: the organization whose analysis or data it reports (for example a news story relaying an EIA forecast has origin "EIA").

Claims:
${axes.map((a, i) => `${i + 1}. ${a}`).join("\n")}

Sources:
${todo.map((u) => `<source url="${u}">\n${texts.get(u)}\n</source>`).join("\n")}

Reply with only a JSON array: [{"url": "...", "origin": "...", "stances": {"<claim text exactly as given>": "support|dispute|mixed|silent"}}]`;
      const r = await fetch((process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com") + "/v1/messages", {
        method: "POST",
        headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: STANCE_MODEL, max_tokens: 2000, messages: [{ role: "user", content: prompt }] }),
      });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      const body = await r.json();
      const txt = (body.content || []).map((c) => c.text || "").join("");
      const list = JSON.parse(txt.slice(txt.indexOf("["), txt.lastIndexOf("]") + 1));
      if (run !== thisRun) return;
      for (const item of list) {
        if (!item?.url || !texts.has(item.url)) continue;
        for (const a of axes) scored.add(item.url + "\u0000" + a);
        emit({ type: "canvas", subtype: "stance", url: item.url, origin: item.origin || "", stances: item.stances || {} });
      }
    } catch (err) {
      console.error("stance scoring failed:", err.message);
      for (const u of todo) for (const a of axes) scored.add(u + "\u0000" + a); // do not retry in a loop
    } finally { busy = false; }
  }
  return { observe, reset };
})();

// ---------- http ----------
const page = () => {
  const html = readFileSync(join(ROOT, "canvas.html"), "utf8");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><script>window.NC_BRIDGE=true</script></head><body>${html}</body></html>`;
};
const safeName = (n) => /^[\w.-]+\.jsonl$/.test(n) && !n.includes("..");

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (req.method === "GET" && url.pathname === "/") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(page()); }
    if (req.method === "GET" && url.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": connected\n\n");
      if (run) { send(res, { type: "canvas", subtype: "reset" }); for (const ev of run.events) send(res, ev); }
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 15000);
      req.on("close", () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/runs") {
      const list = readdirSync(RUNS).filter((n) => n.endsWith(".jsonl")).sort().reverse();
      res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(list));
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/runs/")) {
      const name = decodeURIComponent(url.pathname.slice("/api/runs/".length));
      if (!safeName(name) || !existsSync(join(RUNS, name))) { res.writeHead(404); return res.end("No such run."); }
      res.writeHead(200, { "content-type": "application/x-ndjson" }); return res.end(readFileSync(join(RUNS, name)));
    }
    if (req.method === "POST" && url.pathname === "/api/ask") {
      let body = ""; for await (const chunk of req) body += chunk;
      const prompt = String(JSON.parse(body || "{}").prompt || "").trim();
      if (!prompt) { res.writeHead(400); return res.end("Write a question first."); }
      const id = startRun(prompt);
      res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ id }));
    }
    res.writeHead(404); res.end("Not found.");
  } catch (err) {
    res.writeHead(err.message.includes("already in progress") ? 409 : 500); res.end(err.message);
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Narrative Canvas: http://localhost:${PORT}`);
  console.log(`  tools: WebSearch WebFetch Read Grep Glob${ALLOW_CODE ? " Bash(python3)" : ""}${ALLOW_WRITE ? " Write" : ""}`);
  console.log(`  stance scoring: ${STANCE_ON ? "on (" + STANCE_MODEL + ")" : "off" + (process.env.ANTHROPIC_API_KEY ? "" : " (set ANTHROPIC_API_KEY to turn it on)")}`);
  if (firstPrompt) startRun(firstPrompt);
});
