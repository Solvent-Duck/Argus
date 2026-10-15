// The adapter: folds stream events into canvas state.
// Pure bookkeeping, nothing here knows about pixels. `apply` mutates in place for speed;
// the Timeline takes structured clones as checkpoints, so state must stay structured-cloneable
// (plain objects, arrays and Maps only).

import {
  type AgentEvent,
  type ArgusEvent,
  type ContentBlock,
  type ControlKind,
  type ControlResponse,
  isMessage,
  type SessionStatus,
  type Stance,
  type ToolUseBlock,
} from "./events.ts";
import { axesIn, basename, clip, domainOf, figuresIn, parseLinks, stripMarkers, textOf } from "./text.ts";
import { parseVisual, refsOf, type Visual, visualKindOfTool } from "./visual.ts";

export type Phase = "gather" | "weigh" | "conclude" | "done";
export type Status = "idle" | "pending" | "done" | "failed";

export interface SearchResult {
  id: string;
  url: string;
  title: string;
}
export interface Query {
  id: string;
  toolId: string;
  tool: string;
  label: string;
  status: Status;
  results: SearchResult[];
  t: number;
  doneT: number | null;
}
export interface Source {
  id: string;
  url: string;
  domain: string;
  title: string;
  status: Status;
  extract: string;
  stance: Record<string, Stance>;
  origin: string;
  /** id of the search-result dot this source was opened from, if any */
  fromDot: string | undefined;
  read: boolean;
  prompt: string;
  t: number | undefined;
  doneT: number | undefined;
}
export interface Axis {
  id: string;
  text: string;
  t: number;
}
export type WorkKind = "transform" | "effect";
export interface Work {
  id: string;
  toolId: string;
  tool: string;
  kind: WorkKind;
  label: string;
  detail: string;
  status: Status;
  out: string;
  t: number;
}
export interface Figure {
  id: string;
  label: string;
  value: string;
  ref: string;
  t: number;
}
/** A visual the agent put on the canvas with a `present_*` tool. Revising an id replaces `visual` and bumps `rev`. */
export interface ShownVisual {
  /** node id, `v:<visual id>` */
  id: string;
  visual: Visual;
  /** when it first appeared */
  t: number;
  rev: number;
}
export interface Thought {
  id: string;
  text: string;
  anchor: string;
  t: number;
}
export type ChatItem =
  | { kind: "user"; text: string; turn: number }
  | { kind: "text" | "answer"; text: string }
  | { kind: "control"; id: string };
export interface Control {
  id: string;
  kind: ControlKind;
  tool: string;
  toolUseId: string | undefined;
  input: Record<string, unknown>;
  meta: Record<string, unknown>;
  status: "pending" | "answered" | "cancelled";
  response: ControlResponse | undefined;
  t: number;
}
export interface Capabilities {
  tools: string[];
  mcpServers: { name: string; status: string; source?: string }[];
  skills: string[];
  commands: string[];
  permissionMode: string;
}
export interface Todo {
  text: string;
  status: string;
}
type ToolRef =
  | { kind: "query" | "work" | "todo" | "visual"; ref: string }
  | { kind: "source"; ref: string; url: string };

export interface RunState {
  prompt: string;
  model: string;
  phase: Phase;
  startedAt: number;
  endedAt: number | null;
  error: string | null;
  /** user turns so far */
  turns: number;
  /** live session id and status, when the recording comes from the bridge */
  session: { id: string; status: SessionStatus } | null;
  capabilities: Capabilities | null;
  controls: Map<string, Control>;
  costUsd: number;
  queries: Query[];
  sources: Source[];
  srcByUrl: Map<string, Source>;
  dotByUrl: Map<string, string>;
  axes: Axis[];
  axisByText: Map<string, Axis>;
  work: Work[];
  workById: Map<string, Work>;
  figures: Figure[];
  visuals: ShownVisual[];
  /** validated visuals waiting for their tool_result: only a call that succeeded reaches the canvas */
  pendingVisuals: Map<string, Visual>;
  thoughts: Thought[];
  chat: ChatItem[];
  todos: Todo[];
  tools: Map<string, ToolRef>;
  /** id of the node the agent cursor sits on ("goal", "chat", or a node id) */
  cursor: string;
  /** number of events applied */
  seq: number;
}

export function freshState(): RunState {
  return {
    prompt: "",
    model: "",
    phase: "gather",
    startedAt: 0,
    endedAt: null,
    error: null,
    turns: 0,
    session: null,
    capabilities: null,
    controls: new Map(),
    costUsd: 0,
    queries: [],
    sources: [],
    srcByUrl: new Map(),
    dotByUrl: new Map(),
    axes: [],
    axisByText: new Map(),
    work: [],
    workById: new Map(),
    figures: [],
    visuals: [],
    pendingVisuals: new Map(),
    thoughts: [],
    chat: [],
    todos: [],
    tools: new Map(),
    cursor: "goal",
    seq: 0,
  };
}

const SEARCH_TOOLS = new Set(["WebSearch", "Grep", "Glob"]);
const READ_TOOLS = new Set(["WebFetch", "Read"]);
const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
/** Shell commands that change the world rather than just compute. Deliberately conservative. */
const EFFECTFUL_SHELL =
  /(^|[\s;&|])(rm|mv|cp|git\s+(commit|push|reset)|curl\s.*-X\s*(POST|PUT|DELETE|PATCH)|npm\s+(i|install)|pip3?\s+install)\b|[^2]>\s*[\w./]/;

export function apply(S: RunState, ev: AgentEvent): void {
  const t = ev._t ?? 0;
  S.seq++;
  if (ev.type === "argus") {
    onArgus(S, ev as ArgusEvent, t);
    return;
  }
  if (ev.type === "system" && ev.subtype === "init") {
    const init = ev as Extract<AgentEvent, { type: "system"; subtype: "init" }>;
    S.model = typeof init.model === "string" ? init.model : "";
    if (!S.turns) S.startedAt = t;
    S.capabilities = {
      tools: Array.isArray(init.tools) ? init.tools : [],
      mcpServers: Array.isArray(init.mcp_servers) ? init.mcp_servers : [],
      skills: Array.isArray(init.skills) ? init.skills : [],
      commands: Array.isArray(init.slash_commands) ? init.slash_commands : [],
      permissionMode: typeof init.permissionMode === "string" ? init.permissionMode : "",
    };
    return;
  }
  if (ev.type === "result") {
    const re = ev as Extract<AgentEvent, { type: "result" }>;
    S.phase = "done";
    S.endedAt = t;
    const result = typeof re.result === "string" ? re.result : "";
    if (re.is_error) S.error = result || "The run ended with an error.";
    if (typeof re.total_cost_usd === "number") S.costUsd = re.total_cost_usd;
    // the answer is the last thing the agent said in this turn
    let last: ChatItem | undefined;
    for (let i = S.chat.length - 1; i >= 0; i--) {
      const m = S.chat[i];
      if (!m || m.kind === "user") break;
      if (m.kind === "text") {
        last = m;
        break;
      }
    }
    if (last && last.kind === "text") last.kind = "answer";
    else if (result) S.chat.push({ kind: "answer", text: stripMarkers(result) });
    registerFigures(S, result, t);
    S.cursor = "chat";
    return;
  }
  if (!isMessage(ev)) return;
  const blocks = ev.message.content;
  if (!Array.isArray(blocks)) return;
  for (const b of blocks as ContentBlock[]) {
    if (ev.type === "assistant") {
      if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking)
        S.thoughts.push({ id: `t${S.thoughts.length}`, text: b.thinking, anchor: S.cursor, t });
      else if (b.type === "text" && typeof b.text === "string" && b.text) onText(S, b.text, t);
      else if (b.type === "tool_use") onToolUse(S, b as ToolUseBlock, t);
    } else if (b.type === "tool_result") {
      onToolResult(S, b as Extract<ContentBlock, { type: "tool_result" }>, t);
    }
  }
}

function onArgus(S: RunState, ev: ArgusEvent, t: number): void {
  switch (ev.subtype) {
    case "turn":
      S.turns++;
      S.prompt = ev.text;
      S.chat.push({ kind: "user", text: ev.text, turn: S.turns });
      S.phase = "gather";
      S.startedAt = t;
      S.endedAt = null;
      S.error = null;
      return;
    case "session":
      S.session = { id: ev.id, status: ev.state };
      if (ev.error) S.error = ev.error;
      return;
    case "control_request":
      S.controls.set(ev.id, {
        id: ev.id,
        kind: ev.kind,
        tool: ev.tool ?? "",
        toolUseId: ev.tool_use_id,
        input: ev.input ?? {},
        meta: ev.meta ?? {},
        status: "pending",
        response: undefined,
        t,
      });
      S.chat.push({ kind: "control", id: ev.id });
      return;
    case "control_response": {
      const c = S.controls.get(ev.id);
      if (c) {
        c.status = "answered";
        c.response = ev.response;
      }
      return;
    }
    case "control_cancelled": {
      const c = S.controls.get(ev.id);
      if (c && c.status === "pending") c.status = "cancelled";
      return;
    }
    case "stance": {
      const src = S.srcByUrl.get(ev.url);
      if (src) {
        src.origin = ev.origin || src.origin;
        Object.assign(src.stance, ev.stances);
      }
      const firstAxis = Object.keys(ev.stances).find((a) => S.axisByText.has(a) && ev.stances[a] !== "silent");
      if (firstAxis) S.cursor = `a:${firstAxis}`;
      return;
    }
    case "header":
      return;
  }
}

function onText(S: RunState, text: string, t: number): void {
  for (const a of axesIn(text)) {
    if (!S.axisByText.has(a)) {
      const ax = { id: `a:${a}`, text: a, t };
      S.axes.push(ax);
      S.axisByText.set(a, ax);
      S.cursor = ax.id;
    }
    if (S.phase === "gather") S.phase = "weigh";
  }
  registerFigures(S, text, t);
  const clean = stripMarkers(text);
  if (clean) S.chat.push({ kind: "text", text: clean });
}

function registerFigures(S: RunState, text: string, t: number): void {
  for (const { label, value, ref } of figuresIn(text)) {
    if (S.figures.some((f) => f.label === label && f.value === value)) continue;
    const f = { id: `f:${S.figures.length}`, label, value, ref, t };
    S.figures.push(f);
    S.cursor = f.id;
    if (S.phase !== "done") S.phase = "conclude";
  }
}

function showVisual(S: RunState, v: Visual, t: number): void {
  const id = `v:${v.id}`;
  const prev = S.visuals.find((x) => x.id === id);
  if (prev) {
    prev.visual = v;
    prev.rev++;
  } else S.visuals.push({ id, visual: v, t, rev: 0 });
  S.cursor = id;
  if (S.phase !== "done") S.phase = "conclude";
}

function ensureSource(S: RunState, url: string, title: string | null, fromDot: string | undefined): Source {
  let s = S.srcByUrl.get(url);
  if (!s) {
    s = {
      id: `s:${url}`,
      url,
      domain: domainOf(url),
      title: title || domainOf(url),
      status: "idle",
      extract: "",
      stance: {},
      origin: "",
      fromDot,
      read: false,
      prompt: "",
      t: undefined,
      doneT: undefined,
    };
    S.srcByUrl.set(url, s);
  }
  return s;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

function onToolUse(S: RunState, b: ToolUseBlock, t: number): void {
  const name = b.name || "tool";
  const input = b.input ?? {};
  const short = name.startsWith("mcp__") ? name.split("__").slice(1).join(" · ") : name;
  const visualKind = visualKindOfTool(name);
  if (visualKind) {
    const parsed = parseVisual({ ...input, kind: visualKind });
    if (parsed.ok) S.pendingVisuals.set(b.id, parsed.visual);
    S.tools.set(b.id, { kind: "visual", ref: b.id });
    return;
  }
  if (SEARCH_TOOLS.has(name)) {
    const q: Query = {
      id: `q:${b.id}`,
      toolId: b.id,
      tool: name,
      label: str(input.query) || str(input.pattern) || short,
      status: "pending",
      results: [],
      t,
      doneT: null,
    };
    S.queries.push(q);
    S.tools.set(b.id, { kind: "query", ref: q.id });
    S.cursor = q.id;
    return;
  }
  if (READ_TOOLS.has(name)) {
    const url = name === "Read" ? `file:${str(input.file_path) || str(input.path)}` : str(input.url);
    const s = ensureSource(S, url, null, S.dotByUrl.get(url));
    if (!S.sources.includes(s)) S.sources.push(s);
    s.status = "pending";
    s.prompt = str(input.prompt);
    s.t = s.t ?? t;
    S.tools.set(b.id, { kind: "source", ref: s.id, url });
    S.cursor = s.id;
    return;
  }
  if (name === "TodoWrite") {
    const todos = Array.isArray(input.todos) ? (input.todos as { content?: string; status?: string }[]) : [];
    S.todos = todos.map((x) => ({ text: str(x.content), status: str(x.status) }));
    S.tools.set(b.id, { kind: "todo", ref: "" });
    return;
  }
  let kind: WorkKind = "transform";
  let label = short;
  let detail = "";
  if (EDIT_TOOLS.has(name)) {
    kind = "effect";
    label = `${name === "Write" ? "Wrote" : "Edited"} ${basename(input.file_path || input.notebook_path)}`;
    detail = str(input.file_path);
  } else if (name === "Bash") {
    const cmd = str(input.command);
    label = str(input.description) || clip(cmd, 48);
    detail = cmd;
    if (EFFECTFUL_SHELL.test(cmd)) kind = "effect";
  } else if (name === "Task" || name === "Agent") {
    label = `Sub-agent: ${str(input.description)}`;
  } else {
    detail = clip(JSON.stringify(input), 80);
  }
  const w: Work = { id: `w:${b.id}`, toolId: b.id, tool: name, kind, label, detail, status: "pending", out: "", t };
  S.work.push(w);
  S.workById.set(w.id, w);
  S.tools.set(b.id, { kind: "work", ref: w.id });
  S.cursor = w.id;
  if (S.phase !== "done") S.phase = "conclude";
}

function onToolResult(S: RunState, b: Extract<ContentBlock, { type: "tool_result" }>, t: number): void {
  const tool = S.tools.get(b.tool_use_id);
  if (!tool) return;
  const body = textOf(b.content);
  const failed = !!b.is_error;
  if (tool.kind === "query") {
    const q = S.queries.find((x) => x.id === tool.ref);
    if (!q) return;
    q.status = failed ? "failed" : "done";
    q.doneT = t;
    const links =
      q.tool === "WebSearch"
        ? parseLinks(b.content)
        : body
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(0, 10)
            .map((p) => ({ url: `file:${p.split(":")[0]}`, title: basename(p) }));
    q.results = links.map((l, i) => {
      const id = `r:${q.toolId}:${i}`;
      if (!S.dotByUrl.has(l.url)) S.dotByUrl.set(l.url, id);
      const s = ensureSource(S, l.url, l.title, id);
      if (!s.fromDot) s.fromDot = id;
      return { id, url: l.url, title: l.title };
    });
    S.cursor = q.id;
  } else if (tool.kind === "source") {
    const s = S.srcByUrl.get(tool.url);
    if (!s) return;
    s.status = failed ? "failed" : "done";
    s.read = !failed;
    s.extract = clip(body, 150);
    s.doneT = t;
  } else if (tool.kind === "visual") {
    const v = S.pendingVisuals.get(tool.ref);
    S.pendingVisuals.delete(tool.ref);
    if (v && !failed) showVisual(S, v, t);
  } else if (tool.kind === "work") {
    const w = S.workById.get(tool.ref);
    if (!w) return;
    w.status = failed ? "failed" : "done";
    w.out = clip(body, 90);
  }
}

// ---------- derived views ----------

export interface StanceTally {
  counts: Record<Stance, number>;
  /** sources that took a position (not silent) */
  n: number;
  /** distinct origins among those sources */
  independent: number;
  urls: string[];
}

export function stanceTally(S: RunState, axisText: string): StanceTally {
  const counts: Record<Stance, number> = { support: 0, dispute: 0, mixed: 0, silent: 0 };
  const origins = new Set<string>();
  const urls: string[] = [];
  for (const s of S.sources) {
    const v = s.stance[axisText];
    if (!v) continue;
    counts[v] = (counts[v] ?? 0) + 1;
    if (v !== "silent") {
      urls.push(s.url);
      origins.add(s.origin || s.domain);
    }
  }
  return { counts, n: urls.length, independent: origins.size, urls };
}

export type TraceLevel = "read" | "computed" | "seen" | "untraced";
export interface FigureTrace {
  level: TraceLevel;
  text: string;
  /** node id the figure traces back to */
  target: string | undefined;
}

/** Where a key figure came from. The one place the canvas checks accuracy. */
export function figureTrace(S: RunState, f: Figure): FigureTrace {
  return traceRef(S, f.ref);
}

/** Where a source reference (a URL, or `tool:<id>`) leads on the canvas. */
export function traceRef(S: RunState, ref: string): FigureTrace {
  if (ref.startsWith("tool:")) {
    const w = S.workById.get(`w:${ref.slice(5)}`);
    return w
      ? { level: "computed", text: `computed · ${clip(w.label, 30)}`, target: w.id }
      : { level: "untraced", text: "untraced · no matching step", target: undefined };
  }
  const s = S.srcByUrl.get(ref);
  if (s?.read) return { level: "read", text: `from ${s.domain}`, target: s.id };
  if (s) return { level: "seen", text: `seen in search, not read · ${s.domain}`, target: s.fromDot };
  return { level: "untraced", text: `untraced · ${domainOf(ref)}`, target: undefined };
}

export interface VisualTrace {
  /** each reference the visual cites, checked against what the agent actually did */
  refs: { ref: string; trace: FigureTrace }[];
  /** the weakest link, or null when the visual cites nothing and is not data (a callout) */
  summary: FigureTrace | null;
}

const STRENGTH: Record<TraceLevel, number> = { untraced: 0, seen: 1, read: 2, computed: 2 };

/** A visual is only as well sourced as its weakest reference. One that cites nothing is untraced, unless it is a callout. */
export function visualTrace(S: RunState, sv: ShownVisual): VisualTrace {
  const refs = refsOf(sv.visual).map((ref) => ({ ref, trace: traceRef(S, ref) }));
  if (!refs.length)
    return {
      refs,
      summary:
        sv.visual.kind === "callout"
          ? null
          : { level: "untraced", text: "untraced · no source given", target: undefined },
    };
  const weakest = refs.reduce((a, b) => (STRENGTH[b.trace.level] < STRENGTH[a.trace.level] ? b : a));
  const text = refs.length > 1 ? `${refs.length} sources · weakest: ${weakest.trace.text}` : weakest.trace.text;
  return { refs, summary: { ...weakest.trace, text } };
}
