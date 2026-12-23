// Wire types for the event stream the canvas consumes (protocol v2).
// Two families share one stream:
//  - Agent SDK messages, verbatim (system, assistant, user, result, and ~40 others; unknown ones are kept and ignored)
//  - Argus events (`type: "argus"`) the bridge injects: header, turn, session state, controls, stance
// The bridge stamps every event with `_t` (ms since the session started) and `seq` (1-based, per session).
// v1 recordings (`type: "canvas"`, from `claude -p`) are upgraded on load by `upgradeEvent`.

export type TextBlock = { type: "text"; text: string };
export type ThinkingBlock = { type: "thinking"; thinking: string };
/**
 * What sort of call a tool the registry does not know is, from whoever translated it (a provider's hook mapping).
 * The words are the Agent Client Protocol's tool kinds.
 */
export type ToolKindHint = "read" | "edit" | "execute" | "search" | "fetch" | "think" | "other";
export type ToolUseBlock = {
  type: "tool_use";
  id: string;
  name: string;
  input?: Record<string, unknown>;
  kind?: ToolKindHint;
};
export type ToolResultBlock = { type: "tool_result"; tool_use_id: string; content?: unknown; is_error?: boolean };
export type ContentBlock =
  | TextBlock
  | ThinkingBlock
  | ToolUseBlock
  | ToolResultBlock
  | { type: string; [k: string]: unknown };

export type Stance = "support" | "dispute" | "mixed" | "silent";

interface Stamped {
  _t?: number;
  seq?: number;
  /** which agent in the workspace produced it; absent in single-agent recordings */
  agent?: string;
  /** the consult microthread it belongs to, for an agent working on another agent's request */
  thread?: string;
}

import type { DocMark } from "./docs.ts";
import type { ToolkitEntry } from "./toolkit.ts";

// ---------- Argus events ----------

export const PROTOCOL_VERSION = 2;

export type Priority = "now" | "next" | "later";
export type PermissionModeName = "default" | "acceptEdits" | "plan" | "auto" | "dontAsk" | "bypassPermissions";
export type SessionStatus = "starting" | "running" | "idle" | "requires_action" | "closed";
export type SessionOrigin = "argus" | "external";

/** image and pdf go to the model as content blocks; text and file are read by the agent from its work folder */
export type AttachmentKind = "image" | "pdf" | "text" | "file";
export interface AttachmentRef {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  kind?: AttachmentKind;
  /** where it sits in the session's work folder, e.g. `attachments/data.csv` */
  path?: string;
  sha256?: string;
  /** base64 bytes, only in recordings exported with embedded attachments */
  data?: string;
}

export interface ArgusHeader extends Stamped {
  type: "argus";
  subtype: "header";
  version: number;
  session: string;
  created: string;
  /** what produced the events: `sdk`, `fake`, or `hook` for a session started outside Argus and reported by hooks */
  runtime?: string;
  /** whose agent it is (`claude`, `codex`, ...); absent in recordings from before the fleet, which are Claude */
  provider?: string;
  /** `external`: started outside Argus and only watched; absent or `argus`: started here */
  origin?: SessionOrigin;
  /** where the agent runs, the repository that folder belongs to (worktrees share their main checkout's), and its branch */
  cwd?: string;
  repo?: string;
  branch?: string;
  /**
   * `owner/name` from the repository's `origin` remote, which is the same on every machine where `repo`, a path,
   * is not. Written only for a session on another machine, whose hook says it: for one here it is looked up.
   */
  repository?: string;
  /** the task it works on and the session that spawned it, from `ARGUS_TASK` and `ARGUS_PARENT` */
  task?: string;
  parent?: string;
  /** the machine it runs on, when that is not the bridge's (it reported over HTTP) */
  host?: string;
}
/** A user turn. Emitted by the bridge when it hands the message to the agent. */
export interface ArgusTurn extends Stamped {
  type: "argus";
  subtype: "turn";
  turn: number;
  text: string;
  priority?: Priority;
  attachments?: AttachmentRef[];
  /** set when this turn was held in the queue first */
  queued?: string;
}
/** A message sent while the agent was busy, held by the bridge until the current turn ends. */
export interface ArgusQueued extends Stamped {
  type: "argus";
  subtype: "queued";
  id: string;
  text: string;
  attachments?: AttachmentRef[];
  /** why it waits: behind the agent's own turn (absent), or for a free slot among the session's busy agents */
  reason?: "capacity";
}
/** A queued message withdrawn before it was sent. */
export interface ArgusDequeued extends Stamped {
  type: "argus";
  subtype: "dequeued";
  id: string;
}
export type EffortName = "low" | "medium" | "high" | "xhigh" | "max";
/** Session settings changed from the UI (or at start). */
export interface ArgusSettings extends Stamped {
  type: "argus";
  subtype: "settings";
  permissionMode?: PermissionModeName;
  model?: string;
  effort?: EffortName;
}
export interface ArgusSessionState extends Stamped {
  type: "argus";
  subtype: "session";
  id: string;
  state: SessionStatus;
  /** a watched session that waits for someone: the call it asks to make, where its hook said */
  asks?: {
    tool: string;
    input: Record<string, unknown>;
    /** where its hook waits for an answer from here: the request's id (`ask-<the hook's process>-<random>`) */
    id?: string;
  };
  /** the request with this id is over: answered, there or here, or withdrawn */
  over?: string;
  error?: string;
  /**
   * On the bridge's lifecycle stream only: this is the session the bridge last started or reopened, the one a page
   * with no session of its own should follow. Other sessions keep running in the background and report without it.
   */
  active?: boolean;
}

/** Things the agent is blocked on until the user answers. */
export type ControlKind = "permission" | "question" | "plan" | "elicitation" | "dialog";

export interface QuestionOption {
  label: string;
  description?: string;
  preview?: string;
}
export interface Question {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
}

export interface ArgusControlRequest extends Stamped {
  type: "argus";
  subtype: "control_request";
  id: string;
  kind: ControlKind;
  tool?: string;
  tool_use_id?: string;
  input?: Record<string, unknown>;
  /** display hints from the SDK: title, description, decisionReason, blockedPath, mcpServer, canAlwaysAllow, defaultToNo */
  meta?: Record<string, unknown>;
}

export type ControlResponse =
  | { kind: "permission"; behavior: "allow"; always?: boolean }
  | { kind: "permission"; behavior: "deny"; message?: string; interrupt?: boolean }
  | { kind: "question"; answers: Record<string, string>; annotations?: Record<string, { notes?: string }> }
  | { kind: "question"; dismissed: true }
  | { kind: "plan"; approve: true; mode?: PermissionModeName }
  | { kind: "plan"; approve: false; feedback?: string }
  | { kind: "elicitation"; action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }
  | { kind: "dialog"; behavior: "completed"; result?: unknown }
  | { kind: "dialog"; behavior: "cancelled" };

export interface ArgusControlResponse extends Stamped {
  type: "argus";
  subtype: "control_response";
  id: string;
  response: ControlResponse;
}
export interface ArgusControlCancelled extends Stamped {
  type: "argus";
  subtype: "control_cancelled";
  id: string;
  reason?: string;
}
export interface ArgusStance extends Stamped {
  type: "argus";
  subtype: "stance";
  url: string;
  origin?: string;
  stances: Record<string, Stance>;
}

/** A dedicated agent in a workspace: who it is and how it runs. */
export interface AgentProfile {
  id: string;
  name: string;
  /** one line: what this agent is for */
  role: string;
  /** appended to the agent's system prompt */
  instructions: string;
  model?: string;
  permissionMode?: PermissionModeName;
  effort?: EffortName;
  /** CSS color for its avatar and labels */
  color: string;
  /** who runs it: absent or `claude` for Claude, else an ACP provider the bridge knows (`cursor`, ...) */
  provider?: string;
  /** the library agent it was copied from */
  libraryId?: string;
  /** stop giving it new turns once it has spent this much (USD, as the SDK reports it at the end of a turn); 0 or absent: no budget */
  budgetUsd?: number;
}
/** The workspace's agents, emitted at start and whenever the roster changes. */
export interface ArgusRoster extends Stamped {
  type: "argus";
  subtype: "roster";
  agents: AgentProfile[];
}
/**
 * One agent asking another with `consult_agent`. The asked agent answers in a turn whose events carry
 * `thread: <id>`; its answer goes back to the asker as the tool's result.
 */
export interface ArgusConsult extends Stamped {
  type: "argus";
  subtype: "consult";
  id: string;
  from: string;
  to: string;
  question: string;
  /** 1 for a consult from an agent you addressed, 2 for one made while answering a consult */
  depth?: number;
  /** the asker's consult_agent call */
  tool_use_id?: string;
}
/** A finding an agent shared with its team with `post_note`; tagged with the agent that posted it. */
export interface ArgusNote extends Stamped {
  type: "argus";
  subtype: "note";
  id: string;
  text: string;
}
/**
 * A deliverable the bridge's distiller built from a turn's answer, for a turn that ended without one. `data` is
 * `Distilled` (distill.ts); the adapter validates it like the agent's own calls. Tagged with the agent.
 */
export interface ArgusDeliverable extends Stamped {
  type: "argus";
  subtype: "deliverable";
  id: string;
  origin: "distilled";
  data: Record<string, unknown>;
}
/**
 * The team's presets (presets.ts), streamed to each agent when it starts and whenever they change, so a recording
 * replays with the presets it was made with. Built-ins are not included.
 */
export interface ArgusPresets extends Stamped {
  type: "argus";
  subtype: "presets";
  presets: Record<string, unknown>[];
  files?: string[];
}
/** A write the bridge refused: another agent changed the file after this one last read it. */
export interface ArgusConflict extends Stamped {
  type: "argus";
  subtype: "conflict";
  /** path relative to the session's work folder */
  file: string;
  /** the name of the agent that changed it */
  other: string;
  kind: "stale_write";
}
/** An agent spent its budget and takes no new turns until it is raised. */
export interface ArgusBudget extends Stamped {
  type: "argus";
  subtype: "budget";
  spentUsd: number;
  budgetUsd: number;
}
export type ConsultStatus = "pending" | "replied" | "failed" | "cancelled" | "timeout";
export interface ArgusConsultReply extends Stamped {
  type: "argus";
  subtype: "consult_reply";
  id: string;
  /** the agent that was asked */
  from: string;
  text: string;
  /** how the consult ended; absent in older recordings, which only recorded replies */
  status?: Exclude<ConsultStatus, "pending">;
}

/**
 * A model call's final output token count. The SDK only reports it in its partial-message stream, which the
 * bridge does not record; this is the one number it keeps from it. `message` is the assistant message id.
 */
/** A session's name and tags, set from the session list, and its branch. The latest of each wins. */
export interface ArgusMeta extends Stamped {
  type: "argus";
  subtype: "meta";
  title?: string;
  tags?: string[];
  /** the branch the session's folder is on now, recorded when it changes */
  branch?: string;
}
/**
 * The answer as it is being typed: the text so far of the model call that is streaming. Sent live only, never
 * recorded (no seq), and replaced by the finished message when it arrives.
 */
export interface ArgusPartial extends Stamped {
  type: "argus";
  subtype: "partial";
  message: string;
  text: string;
}
/**
 * A document being written, as it is typed: the input so far of a call that writes a file or a ticket. Sent live only,
 * never recorded (no seq), and replaced by the call when it is whole.
 */
export interface ArgusDrafting extends Stamped {
  type: "argus";
  subtype: "drafting";
  call: string;
  name: string;
  input: Record<string, unknown>;
}
/**
 * Where a resumed or forked session picks up: the recording it continues, and each agent's SDK session id.
 * Emitted at the start of the resumed recording.
 */
export interface ArgusResumed extends Stamped {
  type: "argus";
  subtype: "resumed";
  from: string;
  fork: boolean;
  /** a fork's work folder (its original's), so the SDK can find the sessions it forked */
  work?: string;
}

/**
 * Some session's summary changed (a watched session reported, or a session here changed status): the fleet should
 * be read again. Sent live on the lifecycle stream only, never recorded.
 */
export interface ArgusFleet extends Stamped {
  type: "argus";
  subtype: "fleet";
}

export interface ArgusUsage extends Stamped {
  type: "argus";
  subtype: "usage";
  message: string;
  output: number;
}

/**
 * The toolkit in force: how to draw MCP, connector and skill calls. Emitted when a session starts and whenever
 * the toolkit files change (after `/setup` saves one), so recordings replay with the toolkit they were made with.
 */
export interface ArgusToolkit extends Stamped {
  type: "argus";
  subtype: "toolkit";
  entries: ToolkitEntry[];
  /** where it was loaded from, for display */
  files?: string[];
}

/** A recorded session, as the bridge lists it (`GET /api/sessions`). */
export interface SessionSummary {
  id: string;
  title: string;
  tags: string[];
  /** ISO time it was created, and epoch ms of its last event */
  created: string;
  updated: number;
  turns: number;
  costUsd: number;
  agents: string[];
  /** whether any agent has an SDK session to resume */
  resumable: boolean;
  /** the session it was forked from */
  forkedFrom?: string;
  /** the work folder its agents ran in (a fork shares its original's) */
  work: string;
  runtime?: string;
  open?: boolean;
  /** an open Argus session's status, or the last one a watched session reported */
  status?: SessionStatus;
  /** who runs it, or its lead: absent for Claude */
  provider?: string;
  /** everyone who runs an agent in it, the lead's first, where they are not all the same */
  providers?: string[];
  origin?: SessionOrigin;
  cwd?: string;
  repo?: string;
  branch?: string;
  /** `owner/name` from the repository's remote: what sessions of one repository on different machines share */
  repository?: string;
  task?: string;
  parent?: string;
  host?: string;
  /** what it was last doing ("Running npm test"), while it works */
  verb?: string;
  /** what it waits for someone to allow or answer */
  asks?: string;
  /** a watched session whose request can be answered from Argus */
  answerable?: boolean;
  /** the titles of the commits it made, oldest first */
  commits?: string[];
  /** the files and tickets it read and wrote, the latest last */
  docs?: DocMark[];
}

/** The agent single-agent recordings belong to. */
export const DEFAULT_AGENT = "lead";
export const DEFAULT_PROFILE: AgentProfile = {
  id: DEFAULT_AGENT,
  name: "Claude",
  role: "General assistant",
  instructions: "",
  color: "#2f56e0",
};

export type ArgusEvent =
  | ArgusHeader
  | ArgusTurn
  | ArgusQueued
  | ArgusDequeued
  | ArgusSettings
  | ArgusSessionState
  | ArgusControlRequest
  | ArgusControlResponse
  | ArgusControlCancelled
  | ArgusStance
  | ArgusRoster
  | ArgusConsult
  | ArgusConsultReply
  | ArgusUsage
  | ArgusNote
  | ArgusDeliverable
  | ArgusPresets
  | ArgusConflict
  | ArgusBudget
  | ArgusToolkit
  | ArgusMeta
  | ArgusPartial
  | ArgusDrafting
  | ArgusResumed
  | ArgusFleet;

// ---------- SDK messages (the subset the adapter reads; everything else passes through as OtherEvent) ----------

export interface SystemInitEvent extends Stamped {
  type: "system";
  subtype: "init";
  model?: string;
  tools?: string[];
  cwd?: string;
  session_id?: string;
  permissionMode?: string;
  mcp_servers?: { name: string; status: string; source?: string }[];
  skills?: string[];
  slash_commands?: string[];
  agents?: string[];
  plugins?: { name: string; path?: string }[];
}
export interface MessageEvent extends Stamped {
  type: "assistant" | "user";
  message: { role?: string; content?: ContentBlock[] | string; id?: string; usage?: MessageUsage };
  parent_tool_use_id?: string | null;
  tool_use_result?: unknown;
  isSynthetic?: boolean;
  session_id?: string;
}
export interface MessageUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}
export interface ResultEvent extends Stamped {
  type: "result";
  subtype?: string;
  is_error?: boolean;
  result?: string;
  total_cost_usd?: number;
  num_turns?: number;
  usage?: MessageUsage;
}
/** Anything else the SDK emits (stream_event, rate_limit_event, system/task_*, ...). */
export interface OtherEvent extends Stamped {
  type: string;
  subtype?: string;
  [k: string]: unknown;
}

// ---------- v1 (claude -p era) ----------

export interface LegacyCanvasEvent extends Stamped {
  type: "canvas";
  subtype: "prompt" | "stance" | "reset";
  text?: string;
  url?: string;
  origin?: string;
  stances?: Record<string, Stance>;
}

export type AgentEvent = ArgusEvent | SystemInitEvent | MessageEvent | ResultEvent | OtherEvent;

export const isArgus = (e: AgentEvent): e is ArgusEvent => e.type === "argus";
export const isMessage = (e: AgentEvent): e is MessageEvent =>
  (e.type === "assistant" || e.type === "user") && typeof (e as MessageEvent).message === "object";

/** Upgrades a v1 event to v2. Returns null for events that only made sense on the v1 wire (reset). */
export function upgradeEvent(e: AgentEvent): AgentEvent | null {
  if (e.type !== "canvas") return e;
  const c = e as unknown as LegacyCanvasEvent;
  const stamp = { _t: c._t, ...(c.seq != null ? { seq: c.seq } : {}) };
  if (c.subtype === "prompt") return { type: "argus", subtype: "turn", turn: 1, text: c.text ?? "", ...stamp };
  if (c.subtype === "stance")
    return { type: "argus", subtype: "stance", url: c.url ?? "", origin: c.origin, stances: c.stances ?? {}, ...stamp };
  return null;
}
