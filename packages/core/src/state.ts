// The adapter: folds stream events into canvas state.
// Pure bookkeeping, nothing here knows about pixels. `apply` mutates in place for speed;
// state stays plain objects, arrays and Maps.

import { chooseView } from "./chooser.ts";
import {
  BEGIN_TASK_TOOL,
  beginDeliverable,
  type Deliverable,
  parseTaskOp,
  type TaskOp,
  UPDATE_TASK_TOOL,
  updateDeliverable,
} from "./deliverable.ts";
import { distilledOps, distilledSchema } from "./distill.ts";
import {
  type AgentEvent,
  type ArgusControlRequest,
  type ArgusEvent,
  type AttachmentRef,
  type ContentBlock,
  type ControlKind,
  type ControlResponse,
  isMessage,
  type MessageUsage,
  type SessionStatus,
  type Stance,
  type ToolUseBlock,
} from "./events.ts";
import {
  type MessageVisual,
  mergeObject,
  messageSentBy,
  type ObjectVisual,
  objectKindOfTool,
  parseObject,
} from "./objects.ts";
import { type Preset, parsePresets } from "./presets.ts";
import { produce } from "./produces.ts";
import { axesIn, clip, domainOf, figuresIn, stripMarkers, textOf } from "./text.ts";
import type { ToolkitEntry } from "./toolkit.ts";
import {
  type CallExtra,
  type CallKind,
  CLAIM_TOOL,
  describeResult,
  describeTool,
  FIGURE_TOOL,
  liteInput,
  parseJson,
  type ToolInfo,
  toolkitEntryFor,
} from "./tools.ts";
import { VIEW_TOOL } from "./view.ts";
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
  summary: string;
  t: number;
  doneT: number | null;
  turn: number;
  scope: string;
  /** tokens its results added to the agent's context */
  tokens?: number;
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
  /** the turn it was first read in; 0 until read */
  turn: number;
  scope: string;
  /** every fetch of this source */
  toolIds: string[];
  /** tokens its pages added to the agent's context, over every fetch */
  tokens?: number;
}
export interface Axis {
  id: string;
  text: string;
  t: number;
  turn: number;
}
/** @deprecated use CallKind */
export type WorkKind = CallKind;
/** A tool call drawn as a card: everything that is not a search or a read. */
export interface Work {
  id: string;
  toolId: string;
  tool: string;
  kind: CallKind;
  label: string;
  detail: string;
  status: Status;
  /** one-line result summary */
  out: string;
  t: number;
  doneT: number | null;
  turn: number;
  /** "main", or the tool_use id of the sub-agent call it ran inside */
  scope: string;
  server?: string;
  extra?: CallExtra;
  /** set when the call needed the user's permission */
  permission?: "pending" | "allowed" | "denied";
  /** id of the control request the agent is blocked on for this call, while unanswered */
  waiting?: string;
  /** hooks that ran around this call, in order (at most a few kept) */
  hooks?: HookRun[];
  /** seconds elapsed, from tool_progress, while running */
  elapsedS?: number;
  /** tokens its result added to the agent's context */
  tokens?: number;
  /** icon name from a toolkit entry */
  icon?: string;
  /** URLs and `file:` paths it points at, from a toolkit entry */
  urls?: string[];
}
export interface Figure {
  id: string;
  label: string;
  value: string;
  ref: string;
  t: number;
  turn: number;
}
/** A visual the agent put on the canvas with a `present_*` tool. Revising an id replaces `visual` and bumps `rev`. */
export interface ShownVisual {
  /** node id, `v:<visual id>` */
  id: string;
  visual: Visual;
  /** when it first appeared */
  t: number;
  /** when it last appeared or was revised */
  changedT: number;
  rev: number;
  /** the turn it first appeared in; revisions stay in that band */
  turn: number;
}
export interface Thought {
  id: string;
  text: string;
  anchor: string;
  t: number;
  /** the model call it came from, and that call's output tokens once known */
  msg?: string;
  tokens?: number;
}
/** `thread`: the consult it answers, for a turn an agent took on another agent's request */
export type ChatItem = { t: number; thread?: string } & (
  | { kind: "user"; text: string; turn: number; attachments?: AttachmentRef[] }
  | { kind: "queued"; id: string; text: string; attachments?: AttachmentRef[]; reason?: "capacity" }
  | { kind: "text" | "answer"; text: string }
  | { kind: "control"; id: string }
  /** a note in the conversation: context compacted, a session resumed */
  | { kind: "marker"; text: string }
);
/** A rate limit the account is near or over, from the latest rate_limit_event. */
export interface RateLimit {
  status: "allowed" | "allowed_warning" | "rejected";
  /** epoch seconds */
  resetsAt?: number;
  type?: string;
  utilization?: number;
}
/** A divider on the canvas: where the context was compacted. */
export interface Marker {
  id: string;
  kind: "compact";
  text: string;
  t: number;
  turn: number;
}
/** A hook that ran around a tool call (from includeHookEvents). */
export interface HookRun {
  name: string;
  event: string;
  outcome?: "success" | "error" | "cancelled";
}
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
  /** for a permission to send a message the agent presented: that message, as it stood when asked */
  envelope?: { id: string; message: MessageVisual };
}
/** A request as it stands before anyone answers it. */
export const pendingControl = (e: Omit<ArgusControlRequest, "type" | "subtype">, t: number): Control => ({
  id: e.id,
  kind: e.kind,
  tool: e.tool ?? "",
  toolUseId: e.tool_use_id,
  input: e.input ?? {},
  meta: e.meta ?? {},
  status: "pending",
  response: undefined,
  t,
});
export type TaskStatus = "running" | "completed" | "failed" | "stopped";
/**
 * A sub-agent (an `Agent`/`Task` call) or other background task. Everything a sub-agent does carries its call's
 * tool_use id as its scope, so `id` is both the call and the scope. Fed by the call and its result, and by the
 * SDK's task_started / task_progress / task_updated / task_notification messages.
 */
export interface AgentTask {
  /** the tool_use id that started it */
  id: string;
  /** the SDK's task id, once task_started arrives; what stopTask takes */
  taskId?: string;
  /** "agent", or the SDK's task type for other background work (e.g. a background shell) */
  type: string;
  agentType: string;
  description: string;
  /** the scope it was started from: "main", or the sub-agent it is nested in */
  parent: string;
  /** 1 for a sub-agent of the main agent, 2 for one of those agents' own sub-agents, ... */
  depth: number;
  status: TaskStatus;
  background: boolean;
  usage?: { tokens: number; toolUses: number; durationMs: number };
  lastTool?: string;
  /** progress summary while running, the final summary when done */
  summary?: string;
  error?: string;
  t: number;
  doneT: number | null;
  turn: number;
}
export interface Capabilities {
  tools: string[];
  mcpServers: { name: string; status: string; source?: string }[];
  skills: string[];
  commands: string[];
  agents: string[];
  plugins: string[];
  permissionMode: string;
  model: string;
  effort: string;
}
export interface Todo {
  text: string;
  status: string;
}
interface ToolRef {
  kind: "query" | "source" | "work" | "visual" | "task" | "marker";
  ref: string;
  url?: string;
  name: string;
  input: Record<string, unknown>;
  info: ToolInfo;
  turn: number;
  /** integration and skill results, kept (clipped) so a new toolkit can redraw them */
  result?: { text: string; structured: unknown; isError: boolean };
}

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
  /** how to draw integration calls, from `argus/toolkit`; empty means the default look */
  toolkit: ToolkitEntry[];
  controls: Map<string, Control>;
  /** files the user attached, by turn */
  attachments: (AttachmentRef & { turn: number; t: number })[];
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
  /** work products the agent declared with begin_task, filled in as it works */
  deliverables: Deliverable[];
  /** the team's presets (argus/presets); the built-ins are always available */
  presets: Preset[];
  /** validated task calls waiting for their tool_result */
  pendingTasks: Map<string, TaskOp>;
  /** calls that send a message object the agent presented (tool_use id -> its visual id); sent once they succeed */
  sends: Map<string, string>;
  thoughts: Thought[];
  chat: ChatItem[];
  todos: Todo[];
  tools: Map<string, ToolRef>;
  /** id of the node the agent cursor sits on ("goal", "chat", or a node id) */
  cursor: string;
  /** number of events applied */
  seq: number;
  /** time of the latest event applied */
  lastT: number;
  tokens: TokenUsage;
  /** per-turn revision counters (index = turn); the scene reuses a turn's nodes until its counter moves */
  bandRev: number[];
  /** sub-agents and background tasks, by the tool_use id that started them */
  tasks: Map<string, AgentTask>;
  /** the session's name and tags (argus/meta) */
  title: string;
  tags: string[];
  rateLimit: RateLimit | null;
  /** follow-up prompts the SDK suggested after the latest turn */
  suggestions: string[];
  markers: Marker[];
  /** hook runs by hook id, while waiting for their response */
  hookRuns: Map<string, { work: string; index: number }>;
  /** SDK task id -> tool_use id */
  taskIds: Map<string, string>;
  /** consult id -> the turn this agent took to answer it */
  threads: Map<string, number>;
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
    toolkit: [],
    controls: new Map(),
    attachments: [],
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
    deliverables: [],
    presets: [],
    pendingTasks: new Map(),
    sends: new Map(),
    thoughts: [],
    chat: [],
    todos: [],
    tools: new Map(),
    cursor: "goal",
    lastT: 0,
    seq: 0,
    tokens: freshTokens(),
    bandRev: [],
    tasks: new Map(),
    taskIds: new Map(),
    threads: new Map(),
    title: "",
    tags: [],
    rateLimit: null,
    suggestions: [],
    markers: [],
    hookRuns: new Map(),
  };
}

// ---------- tokens ----------

/**
 * Token accounting. The SDK reports usage per model call, not per step, so steps get theirs by attribution:
 * a tool result's tokens are what it added to the context, measured as the growth of the next call's context
 * (less the previous call's own output) and split between the results that arrived in between by their size.
 * Until that next call, and where a call's final output is unknown, a result is estimated at 4 characters a token.
 */
export interface TokenUsage {
  /** output tokens over the run */
  output: number;
  /** context size of the latest main-thread call */
  context: number;
  /** per main-thread call: its context size and output, and whether the output is final */
  calls: Map<string, { context: number; output: number; final: boolean }>;
  last: string | null;
  /** main-thread results since the last call, waiting for the next call to measure them */
  pending: { toolUseId: string; est: number }[];
  /** what each tool result is currently credited with */
  byTool: Map<string, number>;
  /** whether the recording carries final per-call output counts (argus/usage) */
  exact: boolean;
}

function freshTokens(): TokenUsage {
  return { output: 0, context: 0, calls: new Map(), last: null, pending: [], byTool: new Map(), exact: false };
}

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

/** Credits a tool result with `n` tokens, replacing what it had. */
function creditTool(S: RunState, toolUseId: string, n: number): void {
  const tool = S.tools.get(toolUseId);
  if (!tool) return;
  const delta = n - (S.tokens.byTool.get(toolUseId) ?? 0);
  S.tokens.byTool.set(toolUseId, n);
  const add = <T extends { tokens?: number; turn: number }>(x: T | undefined) => {
    if (!x) return;
    x.tokens = Math.max(0, (x.tokens ?? 0) + delta);
    touch(S, x.turn);
  };
  if (tool.kind === "query") add(S.queries.find((q) => q.id === tool.ref));
  else if (tool.kind === "source") add(tool.url !== undefined ? S.srcByUrl.get(tool.url) : undefined);
  else if (tool.kind === "work") add(S.workById.get(tool.ref));
}

/** A new main-thread call: measure what the results since the last one added, and start tracking this one. */
function onCall(S: RunState, id: string, usage: MessageUsage | undefined): void {
  const T = S.tokens;
  if (T.calls.has(id)) return;
  const context =
    (usage?.input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0);
  const prev = T.last ? T.calls.get(T.last) : undefined;
  if (prev?.final && context > 0 && T.pending.length) {
    const added = context - prev.context - prev.output;
    const est = T.pending.reduce((a, p) => a + p.est, 0);
    if (added > 0 && est > 0) for (const p of T.pending) creditTool(S, p.toolUseId, Math.round((added * p.est) / est));
  }
  T.pending = [];
  T.calls.set(id, { context, output: usage?.output_tokens ?? 0, final: false });
  T.last = id;
  if (context > 0) T.context = context;
}

function onUsage(S: RunState, message: string, output: number): void {
  const T = S.tokens;
  T.exact = true;
  const call = T.calls.get(message);
  const before = call?.final ? call.output : 0;
  if (call) Object.assign(call, { output, final: true });
  T.output += output - before;
  for (const th of S.thoughts) if (th.msg === message) th.tokens = output;
  touch(S, curTurn(S));
}

/** The turn new items belong to. Recordings without turn events count as turn 1. */
const curTurn = (S: RunState) => Math.max(1, S.turns);

/**
 * A turn that is over has nothing running in the foreground. A call still open then is one whose result never came
 * (a hook that did not report, a call cut off with its turn), and would otherwise say "running" for good.
 */
function settle(S: RunState, t: number): void {
  const turn = curTurn(S);
  for (const x of [...S.queries, ...S.sources, ...S.work]) {
    if (x.status !== "pending" || x.turn !== turn) continue;
    if ("waiting" in x && x.waiting) continue;
    if ("toolId" in x && S.tasks.get(x.toolId)?.status === "running") continue;
    x.status = "done";
    x.doneT = t;
    touch(S, x.turn);
  }
}

/** Marks a turn's band as changed, so the scene rebuilds it. */
export function touch(S: RunState, turn: number): void {
  S.bandRev[turn] = (S.bandRev[turn] ?? 0) + 1;
}

/** Items that cite sources across turns (claims, figures, visuals), so a source change touches their bands too. */
function touchResearch(S: RunState): void {
  for (const a of S.axes) touch(S, a.turn);
  for (const f of S.figures) touch(S, f.turn);
  for (const v of S.visuals) touch(S, v.turn);
}

export function apply(S: RunState, ev: AgentEvent): void {
  if (typeof ev.thread !== "string" || !ev.thread) {
    applyEvent(S, ev);
    return;
  }
  // a turn taken on another agent's request: tag what it says, so the shared thread can nest it under the consult
  const before = new Set(S.chat);
  applyEvent(S, ev);
  for (const m of S.chat) if (!before.has(m)) m.thread = ev.thread;
}

function applyEvent(S: RunState, ev: AgentEvent): void {
  const t = ev._t ?? 0;
  S.seq++;
  S.lastT = Math.max(S.lastT, t);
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
      agents: Array.isArray(init.agents) ? init.agents.filter((a) => typeof a === "string") : [],
      plugins: Array.isArray(init.plugins) ? init.plugins.map((p) => String(p?.name ?? "")).filter(Boolean) : [],
      // settings changed from the UI win over the init that follows them
      permissionMode:
        S.capabilities?.permissionMode || (typeof init.permissionMode === "string" ? init.permissionMode : ""),
      model: typeof init.model === "string" ? init.model : "",
      effort: S.capabilities?.effort ?? "",
    };
    return;
  }
  if (ev.type === "result") {
    const re = ev as Extract<AgentEvent, { type: "result" }>;
    S.phase = "done";
    S.endedAt = t;
    settle(S, t);
    const result = typeof re.result === "string" ? re.result : "";
    if (re.is_error) S.error = result || "The run ended with an error.";
    if (typeof re.total_cost_usd === "number") S.costUsd = re.total_cost_usd;
    // recordings without per-call counts still get the turn's output total
    if (!S.tokens.exact && typeof re.usage?.output_tokens === "number") S.tokens.output += re.usage.output_tokens;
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
    else if (result) S.chat.push({ kind: "answer", text: stripMarkers(result), t });
    registerFigures(S, result, t);
    S.cursor = "chat";
    return;
  }
  if (ev.type === "system" && ev.subtype === "status") {
    const mode = (ev as { permissionMode?: unknown }).permissionMode;
    if (typeof mode === "string" && S.capabilities) S.capabilities = { ...S.capabilities, permissionMode: mode };
    return;
  }
  if (onPolish(S, ev, t)) return;
  if (ev.type === "system" && ev.subtype === "elicitation_complete") {
    // a URL-mode elicitation (usually a sign-in) the server says is finished
    const id = (ev as { elicitation_id?: unknown }).elicitation_id;
    for (const c of S.controls.values())
      if (c.kind === "elicitation" && id && c.meta.elicitationId === id) c.meta = { ...c.meta, completed: true };
    return;
  }
  if (ev.type === "system" && typeof ev.subtype === "string" && ev.subtype.startsWith("task_")) {
    onTaskEvent(S, ev as TaskEvent, t);
    return;
  }
  if (ev.type === "tool_progress") {
    const id = String((ev as { tool_use_id?: unknown }).tool_use_id ?? "");
    const w = S.workById.get(`w:${id}`);
    const secs = (ev as { elapsed_time_seconds?: unknown }).elapsed_time_seconds;
    if (w && w.status === "pending" && typeof secs === "number") {
      w.elapsedS = Math.round(secs);
      touch(S, w.turn);
    }
    return;
  }
  if (!isMessage(ev)) return;
  const blocks = ev.message.content;
  if (!Array.isArray(blocks)) return;
  const scope = typeof ev.parent_tool_use_id === "string" && ev.parent_tool_use_id ? ev.parent_tool_use_id : "main";
  const msg = ev.type === "assistant" && typeof ev.message.id === "string" ? ev.message.id : undefined;
  if (msg && scope === "main") onCall(S, msg, ev.message.usage);
  for (const b of blocks as ContentBlock[]) {
    if (ev.type === "assistant") {
      if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking) {
        const final = msg ? S.tokens.calls.get(msg) : undefined;
        S.thoughts.push({
          id: `t${S.thoughts.length}`,
          text: b.thinking,
          anchor: S.cursor,
          t,
          ...(msg ? { msg } : {}),
          ...(final?.final ? { tokens: final.output } : {}),
        });
      } else if (b.type === "text" && typeof b.text === "string" && b.text) {
        // a sub-agent's own narration is not part of the conversation
        if (scope === "main") onText(S, b.text, t);
      } else if (b.type === "tool_use") onToolUse(S, b as ToolUseBlock, t, scope);
    } else if (b.type === "tool_result") {
      const r = b as Extract<ContentBlock, { type: "tool_result" }>;
      onToolResult(S, r, t, ev.tool_use_result);
      if (S.tools.has(r.tool_use_id)) {
        const est = estimateTokens(textOf(r.content));
        creditTool(S, r.tool_use_id, est);
        if (scope === "main") S.tokens.pending.push({ toolUseId: r.tool_use_id, est });
      }
    }
  }
}

function onArgus(S: RunState, ev: ArgusEvent, t: number): void {
  switch (ev.subtype) {
    case "turn":
      S.turns++;
      S.prompt = ev.text;
      if (ev.thread) S.threads.set(ev.thread, S.turns);
      if (ev.queued) S.chat = S.chat.filter((m) => !(m.kind === "queued" && m.id === ev.queued));
      S.chat.push({
        t,
        kind: "user",
        text: ev.text,
        turn: S.turns,
        ...(ev.attachments?.length ? { attachments: ev.attachments } : {}),
      });
      for (const a of ev.attachments ?? []) {
        S.attachments.push({ ...a, turn: S.turns, t }); // data is present only in exported recordings, and capped at 1 MB
        touch(S, S.turns);
      }
      S.phase = "gather";
      S.suggestions = [];
      S.startedAt = t;
      S.endedAt = null;
      S.error = null;
      return;
    case "queued":
      S.chat.push({
        t,
        kind: "queued",
        id: ev.id,
        text: ev.text,
        ...(ev.attachments?.length ? { attachments: ev.attachments } : {}),
        ...(ev.reason ? { reason: ev.reason } : {}),
      });
      return;
    case "conflict":
      S.chat.push({
        kind: "marker",
        text: `Didn't overwrite ${ev.file}: ${ev.other} changed it after this agent last read it`,
        t,
      });
      return;
    case "budget":
      S.chat.push({
        kind: "marker",
        text: `Spent $${ev.spentUsd.toFixed(2)} of its $${ev.budgetUsd.toFixed(2)} budget; it takes no new turns until the budget is raised`,
        t,
      });
      return;
    case "dequeued":
      S.chat = S.chat.filter((m) => !(m.kind === "queued" && m.id === ev.id));
      return;
    case "settings":
      S.capabilities = {
        ...(S.capabilities ?? {
          tools: [],
          mcpServers: [],
          skills: [],
          commands: [],
          agents: [],
          plugins: [],
          permissionMode: "",
          model: "",
          effort: "",
        }),
        ...(ev.permissionMode ? { permissionMode: ev.permissionMode } : {}),
        ...(ev.model ? { model: ev.model } : {}),
        ...(ev.effort ? { effort: ev.effort } : {}),
      };
      if (ev.model) S.model = ev.model;
      return;
    case "session":
      S.session = { id: ev.id, status: ev.state };
      if (ev.error) S.error = ev.error;
      return;
    case "control_request": {
      // a send of a message the agent presented: the card draws the envelope as it stood when asked
      const sent = ev.kind === "permission" ? messageSentBy(S.visuals, ev.tool ?? "", ev.input ?? {}) : undefined;
      S.controls.set(ev.id, {
        ...pendingControl(ev, t),
        ...(sent ? { envelope: { id: sent.id, message: sent.visual as MessageVisual } } : {}),
      });
      S.chat.push({ kind: "control", id: ev.id, t });
      linkControl(S, ev.tool_use_id, (w) => {
        if (ev.kind === "permission") w.permission = "pending";
        w.waiting = ev.id;
      });
      return;
    }
    case "control_response": {
      const c = S.controls.get(ev.id);
      if (c) {
        c.status = "answered";
        c.response = ev.response;
        const r = ev.response;
        linkControl(S, c.toolUseId, (w) => {
          delete w.waiting;
          if (r.kind === "permission") w.permission = r.behavior === "allow" ? "allowed" : "denied";
          else if (r.kind === "question" && "answers" in r && w.extra?.type === "questions")
            w.extra = { ...w.extra, answers: r.answers };
          else if (r.kind === "plan" && w.extra?.type === "plan") w.extra = { ...w.extra, approved: r.approve };
        });
      }
      return;
    }
    case "control_cancelled": {
      const c = S.controls.get(ev.id);
      if (c && c.status === "pending") {
        c.status = "cancelled";
        linkControl(S, c.toolUseId, (w) => {
          delete w.waiting;
          if (w.permission === "pending") w.permission = "denied";
        });
      }
      return;
    }
    case "stance": {
      const src = S.srcByUrl.get(ev.url);
      if (src) {
        src.origin = ev.origin || src.origin;
        Object.assign(src.stance, ev.stances);
        touch(S, src.turn);
        touchResearch(S);
      }
      const firstAxis = Object.keys(ev.stances).find((a) => S.axisByText.has(a) && ev.stances[a] !== "silent");
      if (firstAxis) S.cursor = `a:${firstAxis}`;
      return;
    }
    case "deliverable": {
      const parsed = distilledSchema.safeParse(ev.data);
      const ops = parsed.success ? distilledOps(parsed.data, ev.id) : null;
      if (!ops) return;
      const d = beginDeliverable(S.deliverables, ops.begin, t, curTurn(S), S.presets);
      d.origin = "distilled";
      updateDeliverable(S.deliverables, ops.update, t);
      for (const v of ops.visuals) showVisual(S, v, t, d.turn);
      touch(S, d.turn);
      return;
    }
    case "presets": {
      // invalid presets are skipped rather than failing the replay
      const parsed = parsePresets(ev.presets);
      S.presets = parsed.ok ? parsed.presets : [];
      return;
    }
    case "toolkit":
      S.toolkit = Array.isArray(ev.entries) ? ev.entries : [];
      redescribe(S);
      return;
    case "meta":
      if (typeof ev.title === "string") S.title = ev.title;
      if (Array.isArray(ev.tags)) S.tags = ev.tags.filter((x) => typeof x === "string");
      return;
    case "resumed":
      S.chat.push({ kind: "marker", text: ev.fork ? `Forked from ${ev.from}` : "Resumed", t });
      return;
    case "partial":
    case "drafting":
      // live typing only: the web app shows it outside the timeline
      return;
    case "header":
      return;
    case "usage":
      onUsage(S, ev.message, ev.output);
      return;
  }
}

function linkControl(S: RunState, toolUseId: string | undefined, fn: (w: Work) => void): void {
  const w = toolUseId ? S.workById.get(`w:${toolUseId}`) : undefined;
  if (!w) return;
  fn(w);
  touch(S, w.turn);
}

/** Redraws integration calls already on the canvas with the current toolkit. Calls keep their lane. */
function redescribe(S: RunState): void {
  for (const ref of S.tools.values()) {
    if (ref.kind !== "work") continue;
    const w = S.workById.get(ref.ref);
    // only calls a toolkit can draw: MCP tools and skills (built-ins keep their own descriptor)
    if (!w || (!ref.name.startsWith("mcp__") && ref.name !== "Skill")) continue;
    const info = describeTool(ref.name, ref.input, S.toolkit);
    if (info.role !== "call") continue;
    ref.info = info;
    w.kind = info.kind;
    w.label = info.label;
    w.detail = info.detail;
    if (info.icon) w.icon = info.icon;
    else delete w.icon;
    let urls = info.urls ?? [];
    if (ref.result && w.status !== "pending") {
      const r = describeResult(ref.name, ref.input, ref.result, info, S.toolkit);
      w.out = r.summary;
      urls = [...new Set([...urls, ...(r.urls ?? [])])];
    }
    if (urls.length) w.urls = urls;
    else delete w.urls;
    touch(S, w.turn);
  }
}

function declareClaim(S: RunState, text: string, t: number): void {
  if (!S.axisByText.has(text)) {
    const ax = { id: `a:${text}`, text, t, turn: curTurn(S) };
    touch(S, ax.turn);
    S.axes.push(ax);
    S.axisByText.set(text, ax);
    S.cursor = ax.id;
  }
  if (S.phase === "gather") S.phase = "weigh";
}

function onText(S: RunState, text: string, t: number): void {
  // older recordings declare claims and figures with text markers; newer ones call the argus tools
  for (const a of axesIn(text)) declareClaim(S, a, t);
  registerFigures(S, text, t);
  const clean = stripMarkers(text);
  if (clean) S.chat.push({ kind: "text", text: clean, t });
}

function registerFigures(S: RunState, text: string, t: number): void {
  for (const { label, value, ref } of figuresIn(text)) addFigure(S, label, value, ref, t);
}

function addFigure(S: RunState, label: string, value: string, ref: string, t: number): void {
  if (S.figures.some((f) => f.label === label && f.value === value)) return;
  const f = { id: `f:${S.figures.length}`, label, value, ref, t, turn: curTurn(S) };
  S.figures.push(f);
  touch(S, f.turn);
  S.cursor = f.id;
  if (S.phase !== "done") S.phase = "conclude";
}

function showVisual(S: RunState, next: Visual, t: number, turn: number): void {
  const id = `v:${next.id}`;
  const prev = S.visuals.find((x) => x.id === id);
  // objects merge into the one they revise: list items by id, a message keeping its previous draft
  const v =
    next.kind === "entity" || next.kind === "finding" || next.kind === "message"
      ? mergeObject(prev?.visual as ObjectVisual | undefined, next, t)
      : next;
  if (prev) {
    prev.visual = v;
    prev.rev++;
    prev.changedT = t;
    touch(S, prev.turn);
  } else {
    S.visuals.push({ id, visual: v, t, changedT: t, rev: 0, turn });
    touch(S, turn);
  }
  // a view joins the deliverable it names; any other visual joins the latest deliverable of its turn
  const key = v.view?.deliverable ?? ("deliverable" in v ? v.deliverable : undefined);
  const owner =
    S.deliverables.find((x) => x.panels.includes(id)) ??
    (key ? S.deliverables.find((x) => x.key === key) : S.deliverables.findLast((x) => x.turn === (prev?.turn ?? turn)));
  if (owner) {
    if (!owner.panels.includes(id)) owner.panels.push(id);
    owner.changedT = t;
    owner.rev++;
    touch(S, owner.turn);
  }
  S.cursor = id;
  if (S.phase !== "done") S.phase = "conclude";
}

function markSent(S: RunState, id: string, t: number): void {
  const sv = S.visuals.find((x) => x.id === id);
  if (sv?.visual.kind !== "message" || sv.visual.status === "sent") return;
  sv.visual = { ...sv.visual, status: "sent" } satisfies MessageVisual;
  sv.rev++;
  sv.changedT = t;
  touch(S, sv.turn);
  for (const d of S.deliverables)
    if (d.panels.includes(id)) {
      d.changedT = t;
      d.rev++;
    }
}

/**
 * Folds what a toolkit entry's `produces` makes of a call into the canvas, through the same checks as the agent's own
 * present_* calls. Returns the title of what it put there.
 */
function produceFrom(
  S: RunState,
  tool: ToolRef,
  raw: { text: string; structured: unknown },
  callId: string,
  t: number,
): string | null {
  const entry = toolkitEntryFor(tool.name, tool.input, S.toolkit);
  if (!entry?.produces) return null;
  const made = produce(entry.produces, { input: tool.input, result: raw.structured ?? parseJson(raw.text) }, callId);
  if (!made) return null;
  const kind = objectKindOfTool(made.tool);
  const parsed = kind ? parseObject(kind, made.input, t) : chooseView(made.input);
  if (!parsed.ok) return null;
  showVisual(S, parsed.visual, t, tool.turn);
  return parsed.visual.title;
}

function applyTask(S: RunState, op: TaskOp, t: number, turn: number): void {
  const d =
    op.op === "begin"
      ? beginDeliverable(S.deliverables, op.data, t, turn, S.presets)
      : updateDeliverable(S.deliverables, op.data, t);
  if (!d) return;
  touch(S, d.turn);
  S.cursor = d.id;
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
      turn: 0,
      scope: "main",
      toolIds: [],
    };
    S.srcByUrl.set(url, s);
  }
  return s;
}

function onToolUse(S: RunState, b: ToolUseBlock, t: number, scope: string): void {
  const name = b.name || "tool";
  const input = b.input ?? {};
  const info = describeTool(name, input, S.toolkit, b.kind);
  // a sub-agent's work stays in the band its frame is in, even when it runs on in the background past that turn
  const root = scope === "main" ? undefined : S.tasks.get(scopeChain(S, scope).at(-1) ?? "");
  const turn = root?.turn ?? curTurn(S);
  const ref = { name, input: liteInput(input), info, turn };
  touch(S, turn);
  // research lens: claims and key figures are tool calls on the argus server, drawn as claims and figures
  if (name === CLAIM_TOOL || name === FIGURE_TOOL) {
    const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    if (name === CLAIM_TOOL && str(input.claim)) declareClaim(S, clip(str(input.claim), 200), t);
    if (name === FIGURE_TOOL && str(input.label) && str(input.value))
      addFigure(S, clip(str(input.label), 80), clip(str(input.value), 40), str(input.ref), t);
    S.tools.set(b.id, { kind: "marker", ref: b.id, ...ref });
    return;
  }
  // visuals the agent presents with mcp__argus__present_*: validated now, shown once the call succeeds.
  // present_view resolves through the chooser, which is deterministic, so a replay draws what the agent saw.
  const visualKind = visualKindOfTool(name);
  if (visualKind || name === VIEW_TOOL) {
    const parsed = visualKind ? parseVisual({ ...input, kind: visualKind }) : chooseView(input);
    if (parsed.ok) S.pendingVisuals.set(b.id, parsed.visual);
    S.tools.set(b.id, { kind: "visual", ref: b.id, ...ref });
    return;
  }
  // objects (entities, findings, messages): validated now, merged into the canvas once the call succeeds
  const objectKind = objectKindOfTool(name);
  if (objectKind) {
    const parsed = parseObject(objectKind, input, t);
    if (parsed.ok) S.pendingVisuals.set(b.id, parsed.visual);
    S.tools.set(b.id, { kind: "visual", ref: b.id, ...ref });
    return;
  }
  // the deliverable: begin_task and update_task, applied once the call succeeds
  if (name === BEGIN_TASK_TOOL || name === UPDATE_TASK_TOOL) {
    const parsed = parseTaskOp(name, input);
    if (parsed.ok) S.pendingTasks.set(b.id, parsed.op);
    S.tools.set(b.id, { kind: "task", ref: b.id, ...ref });
    return;
  }
  // a call that sends a message the agent presented: the envelope it matches turns sent once the call succeeds
  const sends = messageSentBy(S.visuals, name, input);
  if (sends) S.sends.set(b.id, sends.id);
  if (info.role === "search") {
    const q: Query = {
      id: `q:${b.id}`,
      toolId: b.id,
      tool: name,
      label: info.label,
      status: "pending",
      results: [],
      summary: "",
      t,
      doneT: null,
      turn,
      scope,
    };
    S.queries.push(q);
    S.tools.set(b.id, { kind: "query", ref: q.id, ...ref });
    S.cursor = q.id;
    return;
  }
  if (info.role === "read") {
    const url = info.target ?? "";
    const s = ensureSource(S, url, null, S.dotByUrl.get(url));
    if (!S.sources.includes(s)) {
      S.sources.push(s);
      s.turn = turn;
      s.scope = scope;
    }
    s.status = "pending";
    s.prompt = typeof input.prompt === "string" ? input.prompt : "";
    s.t = s.t ?? t;
    s.toolIds.push(b.id);
    touch(S, s.turn);
    S.tools.set(b.id, { kind: "source", ref: s.id, url, ...ref });
    S.cursor = s.id;
    return;
  }
  const w: Work = {
    id: `w:${b.id}`,
    toolId: b.id,
    tool: name,
    kind: info.kind,
    label: info.label,
    detail: info.detail,
    status: "pending",
    out: "",
    t,
    doneT: null,
    turn,
    scope,
    ...(info.server ? { server: info.server } : {}),
    ...(info.extra ? { extra: info.extra } : {}),
    ...(info.icon ? { icon: info.icon } : {}),
    ...(info.urls ? { urls: info.urls } : {}),
  };
  if (w.extra?.type === "todos") S.todos = w.extra.items;
  if (info.kind === "agent") startTask(S, b.id, input, scope, t, turn);
  S.work.push(w);
  S.workById.set(w.id, w);
  S.tools.set(b.id, { kind: "work", ref: w.id, ...ref });
  S.cursor = w.id;
  if (S.phase !== "done") S.phase = "conclude";
}

function onToolResult(
  S: RunState,
  b: Extract<ContentBlock, { type: "tool_result" }>,
  t: number,
  structured: unknown,
): void {
  const tool = S.tools.get(b.tool_use_id);
  if (!tool) return;
  const failed = !!b.is_error;
  const raw = { text: textOf(b.content), structured, isError: failed };
  const r = describeResult(tool.name, tool.input, raw, tool.info, S.toolkit);
  // an integration whose toolkit entry says its result is a deliverable object or view puts that on the Board too
  const produced =
    !failed && (tool.kind === "work" || tool.kind === "source") ? produceFrom(S, tool, raw, b.tool_use_id, t) : null;
  if (tool.kind === "work" && (tool.info.kind === "integration" || tool.info.server || tool.name === "Skill"))
    tool.result = keepResult(raw);
  const sent = S.sends.get(b.tool_use_id);
  if (sent) {
    S.sends.delete(b.tool_use_id);
    if (!failed) markSent(S, sent, t);
  }
  if (tool.kind === "query") {
    const q = S.queries.find((x) => x.id === tool.ref);
    if (!q) return;
    q.status = failed ? "failed" : "done";
    q.doneT = t;
    q.summary = r.summary;
    q.results = (r.links ?? []).map((l, i) => {
      const id = `r:${q.toolId}:${i}`;
      if (!S.dotByUrl.has(l.url)) S.dotByUrl.set(l.url, id);
      const s = ensureSource(S, l.url, l.title, id);
      if (!s.fromDot) s.fromDot = id;
      return { id, url: l.url, title: l.title };
    });
    touch(S, q.turn);
    S.cursor = q.id;
  } else if (tool.kind === "source") {
    const s = tool.url !== undefined ? S.srcByUrl.get(tool.url) : undefined;
    if (!s) return;
    s.status = failed ? "failed" : "done";
    s.read = s.read || !failed;
    s.extract = r.summary;
    s.doneT = t;
    touch(S, s.turn);
    // the search it came from shows it as read, and claims and figures may cite it
    const dotTurn = s.fromDot ? S.queries.find((q) => q.results.some((x) => x.id === s.fromDot))?.turn : undefined;
    if (dotTurn) touch(S, dotTurn);
    touchResearch(S);
  } else if (tool.kind === "visual") {
    const v = S.pendingVisuals.get(tool.ref);
    S.pendingVisuals.delete(tool.ref);
    if (v && !failed) showVisual(S, v, t, tool.turn);
  } else if (tool.kind === "task") {
    const op = S.pendingTasks.get(tool.ref);
    S.pendingTasks.delete(tool.ref);
    if (op && !failed) applyTask(S, op, t, tool.turn);
  } else {
    const w = S.workById.get(tool.ref);
    if (!w) return;
    w.status = failed ? "failed" : "done";
    // a result that went onto the Board says so, rather than showing its raw JSON
    w.out = produced && /^[[{]/.test(r.summary) ? `On the Board: ${produced}` : r.summary;
    w.doneT = t;
    delete w.elapsedS;
    if (r.extra) w.extra = keepAnswers(w.extra, r.extra);
    if (r.urls?.length) w.urls = [...new Set([...(w.urls ?? []), ...r.urls])];
    if (w.kind === "agent") agentResult(S, b.tool_use_id, structured, failed, t);
    if (w.extra?.type === "todos") S.todos = w.extra.items;
    touch(S, w.turn);
  }
}

// ---------- session polish: rate limits, suggestions, compaction, hooks ----------

/** Handles the stream's housekeeping messages. Returns true if it took the event. */
function onPolish(S: RunState, ev: AgentEvent, t: number): boolean {
  const e = ev as Record<string, unknown> & { type: string; subtype?: string };
  if (e.type === "rate_limit_event") {
    const info = (e.rate_limit_info ?? {}) as Record<string, unknown>;
    const status = info.status;
    if (status === "allowed" || status === "allowed_warning" || status === "rejected")
      S.rateLimit = {
        status,
        ...(typeof info.resetsAt === "number" ? { resetsAt: info.resetsAt } : {}),
        ...(typeof info.rateLimitType === "string" ? { type: info.rateLimitType } : {}),
        ...(typeof info.utilization === "number" ? { utilization: info.utilization } : {}),
      };
    return true;
  }
  if (e.type === "prompt_suggestion") {
    const s = typeof e.suggestion === "string" ? e.suggestion.trim() : "";
    if (s && !S.suggestions.includes(s)) S.suggestions = [...S.suggestions, s].slice(-3);
    return true;
  }
  if (e.type !== "system") return false;
  if (e.subtype === "compact_boundary") {
    const meta = (e.compact_metadata ?? {}) as { trigger?: string; pre_tokens?: number; post_tokens?: number };
    const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
    const sizes =
      typeof meta.pre_tokens === "number"
        ? ` · ${k(meta.pre_tokens)}${typeof meta.post_tokens === "number" ? ` → ${k(meta.post_tokens)}` : ""} tokens`
        : "";
    const text = `Context ${meta.trigger === "manual" ? "compacted" : "compacted automatically"}${sizes}`;
    const turn = curTurn(S);
    S.markers.push({ id: `m:${S.markers.length}`, kind: "compact", text, t, turn });
    S.chat.push({ kind: "marker", text, t });
    touch(S, turn);
    return true;
  }
  if (e.subtype === "hook_started" || e.subtype === "hook_response") {
    const id = typeof e.hook_id === "string" ? e.hook_id : "";
    if (e.subtype === "hook_started") {
      // tool hooks wrap the call the agent is on
      const w = S.workById.get(S.cursor);
      if (!w || !id) return true;
      const hooks = w.hooks ?? [];
      if (hooks.length >= 4) return true;
      hooks.push({ name: String(e.hook_name ?? ""), event: String(e.hook_event ?? "") });
      w.hooks = hooks;
      S.hookRuns.set(id, { work: w.id, index: hooks.length - 1 });
      touch(S, w.turn);
    } else {
      const run = S.hookRuns.get(id);
      const w = run ? S.workById.get(run.work) : undefined;
      const h = run && w?.hooks?.[run.index];
      if (h && (e.outcome === "success" || e.outcome === "error" || e.outcome === "cancelled")) {
        h.outcome = e.outcome;
        touch(S, (w as Work).turn);
      }
      S.hookRuns.delete(id);
    }
    return true;
  }
  return false;
}

// ---------- sub-agents and background tasks ----------

interface TaskEvent {
  type: "system";
  subtype: string;
  task_id?: string;
  tool_use_id?: string;
  description?: string;
  subagent_type?: string;
  task_type?: string;
  is_backgrounded?: boolean;
  usage?: { total_tokens?: number; tool_uses?: number; duration_ms?: number };
  last_tool_name?: string;
  summary?: string;
  status?: string;
  patch?: { status?: string; description?: string; error?: string; is_backgrounded?: boolean };
}

/** The scope's nesting depth: 0 for main. */
function depthOf(S: RunState, scope: string): number {
  return scope === "main" ? 0 : (S.tasks.get(scope)?.depth ?? 1);
}

function startTask(S: RunState, id: string, input: Record<string, unknown>, scope: string, t: number, turn: number) {
  if (S.tasks.has(id)) return;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  S.tasks.set(id, {
    id,
    type: "agent",
    agentType: str(input.subagent_type) || "general-purpose",
    description: str(input.description),
    parent: scope,
    depth: depthOf(S, scope) + 1,
    status: "running",
    background: input.run_in_background === true,
    t,
    doneT: null,
    turn,
  });
}

/** Marks a task's band (and every enclosing frame's band) as changed. */
function touchTask(S: RunState, task: AgentTask): void {
  touch(S, task.turn);
  const w = S.workById.get(`w:${task.id}`);
  if (w) touch(S, w.turn);
}

const FINAL: Record<string, TaskStatus> = {
  completed: "completed",
  failed: "failed",
  stopped: "stopped",
  killed: "stopped",
};

function finishTask(S: RunState, task: AgentTask, status: TaskStatus, t: number): void {
  if (task.status !== "running") return;
  task.status = status;
  task.doneT = t;
  const w = S.workById.get(`w:${task.id}`);
  if (w && w.status === "pending") {
    w.status = status === "completed" ? "done" : "failed";
    w.doneT = t;
    delete w.elapsedS;
  }
}

function onTaskEvent(S: RunState, ev: TaskEvent, t: number): void {
  const taskId = typeof ev.task_id === "string" ? ev.task_id : "";
  if (!taskId) return;
  let id = S.taskIds.get(taskId) ?? (typeof ev.tool_use_id === "string" ? ev.tool_use_id : "");
  if (!id) return;
  let task = S.tasks.get(id);
  if (!task && ev.subtype === "task_started") {
    // background work that is not a sub-agent (a background shell, a workflow): tracked, drawn on its own call
    const w = S.workById.get(`w:${id}`);
    task = {
      id,
      type: ev.task_type || "task",
      agentType: ev.subagent_type || "",
      description: ev.description || w?.label || "",
      parent: w?.scope ?? "main",
      depth: depthOf(S, w?.scope ?? "main") + 1,
      status: "running",
      background: !!ev.is_backgrounded,
      t,
      doneT: null,
      turn: w?.turn ?? curTurn(S),
    };
    S.tasks.set(id, task);
  }
  if (!task) return;
  id = task.id;
  task.taskId = taskId;
  S.taskIds.set(taskId, id);
  const usage = ev.usage
    ? { tokens: ev.usage.total_tokens ?? 0, toolUses: ev.usage.tool_uses ?? 0, durationMs: ev.usage.duration_ms ?? 0 }
    : undefined;
  switch (ev.subtype) {
    case "task_started":
      if (ev.is_backgrounded) task.background = true;
      if (ev.task_type && task.type !== "agent") task.type = ev.task_type;
      break;
    case "task_progress":
      if (usage) task.usage = usage;
      if (ev.last_tool_name) task.lastTool = ev.last_tool_name;
      if (ev.summary) task.summary = ev.summary;
      break;
    case "task_updated": {
      const p = ev.patch ?? {};
      if (p.is_backgrounded !== undefined) task.background = p.is_backgrounded;
      if (p.description) task.description = p.description;
      if (p.error) task.error = p.error;
      const fin = p.status ? FINAL[p.status] : undefined;
      if (fin) finishTask(S, task, fin, t);
      break;
    }
    case "task_notification": {
      if (usage) task.usage = usage;
      if (ev.summary) task.summary = ev.summary;
      finishTask(S, task, FINAL[ev.status ?? ""] ?? "completed", t);
      break;
    }
    default:
      return;
  }
  touchTask(S, task);
}

/** An Agent call's result: finished in the foreground, or launched into the background (still running). */
function agentResult(S: RunState, id: string, structured: unknown, failed: boolean, t: number): void {
  const task = S.tasks.get(id);
  if (!task) return;
  const s = (structured && typeof structured === "object" ? structured : {}) as Record<string, unknown>;
  if (s.status === "async_launched" || s.status === "remote_launched") {
    task.background = true;
    if (typeof s.taskId === "string" && !task.taskId) {
      task.taskId = s.taskId;
      S.taskIds.set(s.taskId, id);
    }
    // the card's own call is done; the task carries on
  } else {
    if (typeof s.totalTokens === "number")
      task.usage = {
        tokens: s.totalTokens,
        toolUses: typeof s.totalToolUseCount === "number" ? s.totalToolUseCount : 0,
        durationMs: typeof s.totalDurationMs === "number" ? s.totalDurationMs : 0,
      };
    finishTask(S, task, failed ? "failed" : "completed", t);
  }
  touchTask(S, task);
}

/** The chain of sub-agent scopes from `scope` up to (not including) main, innermost first. */
export function scopeChain(S: RunState, scope: string): string[] {
  const out: string[] = [];
  let cur = scope;
  while (cur !== "main" && !out.includes(cur)) {
    out.push(cur);
    cur = S.tasks.get(cur)?.parent ?? S.workById.get(`w:${cur}`)?.scope ?? "main";
  }
  return out;
}

/** A result small enough to keep in state. */
function keepResult(r: { text: string; structured: unknown; isError: boolean }) {
  let structured: unknown;
  try {
    structured = r.structured !== undefined && JSON.stringify(r.structured).length <= 4000 ? r.structured : undefined;
  } catch {
    structured = undefined;
  }
  return { text: clip(r.text, 2000), structured, isError: r.isError };
}

/** Answers and approvals already known from a control response survive the tool result. */
function keepAnswers(prev: CallExtra | undefined, next: CallExtra): CallExtra {
  if (prev?.type === "questions" && next.type === "questions" && !next.answers && prev.answers)
    return { ...next, answers: prev.answers };
  if (prev?.type === "plan" && next.type === "plan" && prev.approved !== undefined)
    return { ...next, approved: prev.approved };
  return next;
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
        sv.visual.kind === "callout" || sv.visual.kind === "message"
          ? null
          : { level: "untraced", text: "untraced · no source given", target: undefined },
    };
  const weakest = refs.reduce((a, b) => (STRENGTH[b.trace.level] < STRENGTH[a.trace.level] ? b : a));
  const text = refs.length > 1 ? `${refs.length} sources · weakest: ${weakest.trace.text}` : weakest.trace.text;
  return { refs, summary: { ...weakest.trace, text } };
}
