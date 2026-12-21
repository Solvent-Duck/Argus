// Tool registry: how each tool the agent can call shows up on the canvas.
// One descriptor per built-in tool decides its role (a search with result dots, a source that was read,
// or a call card), its kind (which card and glyph), a label, a result summary, and any extra card data.
// Results are read from the SDK's structured `tool_use_result` when present, falling back to the text.
// Resolution order: built-ins, then toolkit entries (written by `/setup`), then the default integration card for MCP
// tools (including claude.ai connectors), then a plain call card. Nothing is dropped.

import type { Question, ToolKindHint } from "./events.ts";
import { basename, clip, domainOf, type Link, parseLinks } from "./text.ts";
import { entryLinks, findEntry, matchName, renderTemplate, type ToolkitEntry } from "./toolkit.ts";

/** Which card a call gets. */
export type CallKind =
  | "compute"
  | "effect"
  | "integration"
  | "skill"
  | "agent"
  | "question"
  | "plan"
  | "todo"
  | "resource"
  | "consult"
  | "note"
  | "meta";

export type ToolRole = "search" | "read" | "call";

export interface TodoItem {
  text: string;
  status: string;
}

/** Kind-specific data a card shows beyond its label and summary. Kept small: state is cloned for checkpoints. */
export type CallExtra =
  | { type: "todos"; items: TodoItem[] }
  | { type: "questions"; questions: Question[]; answers?: Record<string, string> }
  | { type: "plan"; plan: string; approved?: boolean }
  | { type: "diff"; file: string; added: number; removed: number; created?: boolean }
  | { type: "command"; command: string; background?: boolean }
  /** one agent asking another in the same session; `to` is the other agent's id */
  | { type: "consult"; to: string; question: string; reply?: string };

/** Asks a teammate in the same session and waits for the answer (`{agent, question}`). */
export const CONSULT_TOOL = "mcp__argus__consult_agent";
/** Shares a finding with the team without asking anyone (`{text}`). */
export const POST_NOTE_TOOL = "mcp__argus__post_note";
/** Reads the notes teammates posted since this agent last read them. */
export const READ_NOTES_TOOL = "mcp__argus__read_notes";

/** Research lens: the agent declares a claim to weigh sources against (`{claim}`). Replaces `[[axis:]]`. */
export const CLAIM_TOOL = "mcp__argus__declare_claim";
/** Research lens: the agent cites a key figure in its answer (`{label, value, ref}`). Replaces `[[fig:]]`. */
export const FIGURE_TOOL = "mcp__argus__cite_figure";
/** `/setup`: what the agent can use and which tools the toolkit does not cover yet. */
export const CAPABILITIES_TOOL = "mcp__argus__list_capabilities";
/** `/setup`: validates and saves toolkit entries (`{entries}`), after the user approves. */
export const SAVE_TOOLKIT_TOOL = "mcp__argus__save_toolkit";
/** `/setup`: validates and saves the team's task presets (`{presets}`), after the user approves. */
export const SAVE_PRESETS_TOOL = "mcp__argus__save_presets";

export interface ToolInfo {
  role: ToolRole;
  kind: CallKind;
  label: string;
  detail: string;
  /** MCP server name, for `mcp__<server>__<tool>` */
  server?: string;
  /** for reads: what was read (a URL, `file:<path>`, or `mcp:<server>/<uri>`) */
  target?: string;
  extra?: CallExtra;
  /** icon name from a toolkit entry */
  icon?: string;
  /** URLs and `file:` paths the call points at, from a toolkit entry */
  urls?: string[];
}

export interface ResultInfo {
  summary: string;
  extra?: CallExtra;
  /** for searches: the results to draw as dots */
  links?: Link[];
  /** URLs and `file:` paths the result points at, from a toolkit entry */
  urls?: string[];
}

type Input = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const firstLine = (s: string) =>
  s
    .split("\n")
    .find((l) => l.trim())
    ?.trim() ?? "";

/** Shell commands that change the world rather than just compute. Deliberately conservative. */
const EFFECTFUL_SHELL =
  /(^|[\s;&|])(rm|mv|cp|git\s+(commit|push|reset)|curl\s.*-X\s*(POST|PUT|DELETE|PATCH)|npm\s+(i|install)|pip3?\s+install)\b|[^2]>\s*[\w./]/;

export function splitMcpName(name: string): { server: string; tool: string } | null {
  if (!name.startsWith("mcp__")) return null;
  const [, server = "", ...rest] = name.split("__");
  return { server, tool: rest.join("__") };
}

const humanize = (s: string) => s.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

/** A short, readable one-line rendering of a tool input, for cards that have nothing better. */
export function summarizeInput(input: Input, n = 80): string {
  const parts = Object.entries(input)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  return clip(parts.join(" · "), n);
}

interface Descriptor {
  role: ToolRole;
  kind: CallKind | ((input: Input) => CallKind);
  label: (input: Input, name: string) => string;
  detail?: (input: Input) => string;
  target?: (input: Input) => string;
  extra?: (input: Input) => CallExtra | undefined;
  /** `info` is what describeTool returned for this call, for data the (possibly clipped) input no longer has */
  result?: (r: { text: string; structured: unknown; isError: boolean }, input: Input, info?: ToolInfo) => ResultInfo;
}

const todoItems = (v: unknown): TodoItem[] =>
  arr(v).map((x) => ({ text: str(obj(x).content) || str(obj(x).subject), status: str(obj(x).status) }));

const patchText = (i: Input): string => str(i.command) || str(i.patch) || str(i.input);
const patchFiles = (text: string): string[] =>
  [...text.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map((m) => (m[1] ?? "").trim());

const fileSearch = (r: { text: string; structured: unknown }): ResultInfo => {
  const s = obj(r.structured);
  const files = arr(s.filenames).map(String);
  const list = files.length
    ? files
    : r.text
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => l.split(":")[0] ?? l);
  const n = typeof s.numFiles === "number" ? s.numFiles : list.length;
  return {
    summary: `${n} file${n === 1 ? "" : "s"}`,
    links: list.slice(0, 10).map((p) => ({ url: `file:${p}`, title: basename(p) })),
  };
};

/** Counts added and removed lines in an SDK structuredPatch. */
export function patchStats(patch: unknown): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const h of arr(patch))
    for (const l of arr(obj(h).lines)) {
      const line = String(l);
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) removed++;
    }
  return { added, removed };
}

const BUILTINS: Record<string, Descriptor> = {
  WebSearch: {
    role: "search",
    kind: "compute",
    label: (i) => str(i.query) || "Web search",
    result: (r) => {
      const s = obj(r.structured);
      const structured = arr(s.results).flatMap((x) =>
        arr(obj(x).content).map((c) => ({ url: str(obj(c).url), title: str(obj(c).title) })),
      );
      const links = (structured.length ? structured : parseLinks(r.text))
        .filter((l) => l.url)
        .slice(0, 10)
        .map((l) => ({ url: l.url, title: l.title || domainOf(l.url) }));
      return { summary: `${links.length} results`, links };
    },
  },
  Grep: { role: "search", kind: "compute", label: (i) => str(i.pattern) || "Grep", result: fileSearch },
  Glob: { role: "search", kind: "compute", label: (i) => str(i.pattern) || "Glob", result: fileSearch },
  WebFetch: {
    role: "read",
    kind: "compute",
    label: (i) => domainOf(str(i.url)) || "Web page",
    target: (i) => str(i.url),
    result: (r) => ({ summary: clip(str(obj(r.structured).result) || r.text, 150) }),
  },
  Read: {
    role: "read",
    kind: "compute",
    label: (i) => basename(i.file_path || i.path) || "File",
    target: (i) => `file:${str(i.file_path) || str(i.path)}`,
    result: (r) => {
      const s = obj(r.structured);
      const content = str(obj(s.file).content);
      const t = str(s.type);
      return { summary: clip(content || (t && t !== "text" ? `${t} file` : r.text), 150) };
    },
  },
  ReadMcpResourceTool: {
    role: "read",
    kind: "resource",
    label: (i) => str(i.uri) || "MCP resource",
    target: (i) => `mcp:${str(i.server)}/${str(i.uri)}`,
    result: (r) => ({ summary: clip(r.text, 150) }),
  },
  ListMcpResourcesTool: {
    role: "call",
    kind: "resource",
    label: (i) => (str(i.server) ? `Resources on ${str(i.server)}` : "List MCP resources"),
    result: (r) => {
      const n = arr(r.structured).length;
      return { summary: n ? `${n} resources` : clip(firstLine(r.text), 90) };
    },
  },
  Bash: {
    role: "call",
    kind: (i) => (EFFECTFUL_SHELL.test(str(i.command)) ? "effect" : "compute"),
    label: (i) => str(i.description) || clip(str(i.command), 48),
    detail: (i) => str(i.command),
    extra: (i) => ({ type: "command", command: str(i.command), background: !!i.run_in_background }),
    result: (r, i) => {
      const s = obj(r.structured);
      const bg = str(s.backgroundTaskId);
      if (bg)
        return {
          summary: `running in background · ${bg}`,
          extra: { type: "command", command: str(i.command), background: true },
        };
      const out = str(s.stdout) || r.text;
      const err = str(s.stderr);
      return { summary: clip(firstLine(out) || firstLine(err) || (s.interrupted ? "interrupted" : "no output"), 90) };
    },
  },
  Write: {
    role: "call",
    kind: "effect",
    label: (i) => `Write ${basename(i.file_path)}`,
    detail: (i) => str(i.file_path),
    extra: (i) => ({
      type: "diff",
      file: str(i.file_path),
      added: str(i.content).split("\n").length,
      removed: 0,
      created: true,
    }),
    result: (r, i, info) => {
      const s = obj(r.structured);
      const created = str(s.type) !== "update";
      const before = info?.extra?.type === "diff" ? info.extra.added : str(i.content).split("\n").length;
      const { added, removed } = s.structuredPatch ? patchStats(s.structuredPatch) : { added: before, removed: 0 };
      return {
        summary: `${created ? "created" : "updated"} · +${added} −${removed}`,
        extra: { type: "diff", file: str(i.file_path), added, removed, created },
      };
    },
  },
  Edit: {
    role: "call",
    kind: "effect",
    label: (i) => `Edit ${basename(i.file_path)}`,
    detail: (i) => str(i.file_path),
    result: (r, i) => {
      const { added, removed } = patchStats(obj(r.structured).structuredPatch);
      return { summary: `+${added} −${removed}`, extra: { type: "diff", file: str(i.file_path), added, removed } };
    },
  },
  NotebookEdit: {
    role: "call",
    kind: "effect",
    label: (i) => `Edit ${basename(i.notebook_path)}`,
    detail: (i) => str(i.notebook_path),
  },
  TodoWrite: {
    role: "call",
    kind: "todo",
    label: () => "Plan",
    extra: (i) => ({ type: "todos", items: todoItems(i.todos) }),
    result: (r, i) => {
      const items = todoItems(arr(obj(r.structured).newTodos).length ? obj(r.structured).newTodos : i.todos);
      const done = items.filter((t) => t.status === "completed").length;
      return { summary: `${done} of ${items.length} done`, extra: { type: "todos", items } };
    },
  },
  TaskCreate: { role: "call", kind: "todo", label: (i) => `New task: ${str(i.subject) || str(i.description)}` },
  TaskUpdate: {
    role: "call",
    kind: "todo",
    label: (i) => `Task ${str(i.taskId)}${str(i.status) ? ` → ${str(i.status)}` : ""}`,
  },
  TaskList: { role: "call", kind: "meta", label: () => "Checked tasks" },
  TaskGet: { role: "call", kind: "meta", label: (i) => `Read task ${str(i.taskId)}` },
  Agent: {
    role: "call",
    kind: "agent",
    label: (i) => `${str(i.subagent_type) || "Sub-agent"}: ${str(i.description)}`,
    detail: (i) => clip(str(i.prompt), 140),
    result: (r) => {
      const s = obj(r.structured);
      const status = str(s.status);
      if (status === "async_launched" || status === "remote_launched") return { summary: "running in background" };
      return { summary: clip(firstLine(r.text), 90) };
    },
  },
  Skill: {
    role: "call",
    kind: "skill",
    label: (i) => str(i.skill) || str(i.command) || "Skill",
    detail: (i) => str(i.args),
    result: (r) => ({ summary: r.isError ? clip(firstLine(r.text), 90) : "loaded" }),
  },
  AskUserQuestion: {
    role: "call",
    kind: "question",
    label: (i) => {
      const qs = arr(i.questions);
      const header = str(obj(qs[0]).header);
      return qs.length > 1 ? `${qs.length} questions` : header ? `Question · ${header}` : "Question";
    },
    extra: (i) => ({ type: "questions", questions: arr(i.questions) as Question[] }),
    result: (r, i) => {
      const answers = obj(obj(r.structured).answers) as Record<string, string>;
      const has = Object.keys(answers).length > 0;
      return {
        summary: r.isError ? "not answered" : has ? Object.values(answers).join(" · ") : clip(firstLine(r.text), 90),
        extra: { type: "questions", questions: arr(i.questions) as Question[], ...(has ? { answers } : {}) },
      };
    },
  },
  ExitPlanMode: {
    role: "call",
    kind: "plan",
    label: () => "Plan for approval",
    extra: (i) => ({ type: "plan", plan: clip(str(i.plan), 1200) }),
    result: (r, i) => ({
      summary: r.isError ? "sent back" : "approved",
      extra: { type: "plan", plan: clip(str(i.plan), 1200), approved: !r.isError },
    }),
  },
  EnterPlanMode: { role: "call", kind: "plan", label: () => "Entered plan mode" },
  ToolSearch: {
    role: "call",
    kind: "meta",
    label: (i) => {
      const q = str(i.query);
      return q.startsWith("select:") ? `Loaded ${q.slice(7).split(",").join(", ")}` : `Looked for tools: ${q}`;
    },
  },
};
BUILTINS[CONSULT_TOOL] = {
  role: "call",
  kind: "consult",
  label: (i) => `Asked ${str(i.agent) || "another agent"}`,
  detail: (i) => str(i.question),
  extra: (i) => ({ type: "consult", to: str(i.agent), question: clip(str(i.question), 400) }),
  result: (r, i) => ({
    summary: clip(firstLine(r.text), 90),
    extra: { type: "consult", to: str(i.agent), question: clip(str(i.question), 400), reply: clip(r.text, 600) },
  }),
};
BUILTINS[POST_NOTE_TOOL] = {
  role: "call",
  kind: "note",
  label: (i) => `Note: ${clip(str(i.text), 70)}`,
  detail: (i) => str(i.text),
  result: (r) => ({ summary: clip(firstLine(r.text), 90) }),
};
BUILTINS[READ_NOTES_TOOL] = {
  role: "call",
  kind: "note",
  label: () => "Read the team's notes",
  result: (r) => ({ summary: clip(firstLine(r.text), 90) }),
};
BUILTINS[CLAIM_TOOL] = { role: "call", kind: "meta", label: (i) => `Claim: ${str(i.claim)}` };
BUILTINS[FIGURE_TOOL] = { role: "call", kind: "meta", label: (i) => `Figure: ${str(i.label)}` };
BUILTINS[CAPABILITIES_TOOL] = {
  role: "call",
  kind: "meta",
  label: () => "Checked its tools",
  result: (r) => {
    const n = arr(obj(parseJson(r.text)).uncovered).length;
    return { summary: n ? `${n} without a look yet` : "everything has a look" };
  },
};
BUILTINS[SAVE_TOOLKIT_TOOL] = {
  role: "call",
  kind: "effect",
  label: (i) => {
    const n = arr(i.entries).length;
    return `Save toolkit · ${n} entr${n === 1 ? "y" : "ies"}`;
  },
  result: (r) => ({ summary: clip(firstLine(r.text), 90) }),
};
BUILTINS[SAVE_PRESETS_TOOL] = {
  role: "call",
  kind: "effect",
  label: (i) => {
    const n = arr(i.presets).length;
    return `Save presets · ${n} preset${n === 1 ? "" : "s"}`;
  },
  result: (r) => ({ summary: clip(firstLine(r.text), 90) }),
};
// Codex's file edits: one patch in its own format (`*** Update File: path`, then `+` and `-` lines), in `command`
BUILTINS.apply_patch = {
  role: "call",
  kind: "effect",
  label: (i) => {
    const files = patchFiles(patchText(i));
    return files.length === 1 ? `Edit ${basename(files[0])}` : files.length ? `Edit ${files.length} files` : "Patch";
  },
  detail: (i) => patchFiles(patchText(i)).join(", "),
  extra: (i) => {
    const text = patchText(i);
    const lines = text.split("\n").filter((l) => !l.startsWith("***"));
    return {
      type: "diff",
      file: patchFiles(text)[0] ?? "",
      added: lines.filter((l) => l.startsWith("+")).length,
      removed: lines.filter((l) => l.startsWith("-")).length,
    };
  },
};
BUILTINS.Task = BUILTINS.Agent as Descriptor;
BUILTINS.MultiEdit = BUILTINS.Edit as Descriptor;
BUILTINS.ReadMcpResource = BUILTINS.ReadMcpResourceTool as Descriptor;
BUILTINS.ListMcpResources = BUILTINS.ListMcpResourcesTool as Descriptor;
for (const n of ["BashOutput", "KillShell", "KillBash", "TaskStop", "Monitor"])
  BUILTINS[n] = { role: "call", kind: "meta", label: (_i, name) => humanize(name) };

/** Built-in tool names with a dedicated descriptor. */
export const BUILTIN_TOOLS = Object.keys(BUILTINS);

/** The toolkit entry that draws a call, if any. Built-ins other than Skill keep their own descriptor. */
export function toolkitEntryFor(
  name: string,
  input: Input,
  toolkit: readonly ToolkitEntry[] | undefined,
): ToolkitEntry | undefined {
  if (!toolkit?.length || (BUILTINS[name] && name !== "Skill")) return undefined;
  return findEntry(toolkit, matchName(name, input));
}

function fromEntry(e: ToolkitEntry, name: string, input: Input): ToolInfo {
  const mcp = splitMcpName(name);
  const fallback = name === "Skill" ? str(input.skill) || "Skill" : humanize(mcp?.tool ?? name);
  const label = (e.label && renderTemplate(e.label, { input })) || fallback;
  const urls = entryLinks(e, { input });
  return {
    role: e.lane === "gather" ? "read" : "call",
    kind: e.kind,
    label,
    detail: summarizeInput(input),
    ...(mcp ? { server: mcp.server } : {}),
    ...(e.lane === "gather" ? { target: urls[0] ?? `mcp:${mcp?.server ?? name}/${label}` } : {}),
    ...(e.icon ? { icon: e.icon } : {}),
    ...(urls.length ? { urls } : {}),
  };
}

/** The card a call the registry does not know gets when its translator said what sort of call it is. */
const HINT_KIND: Record<ToolKindHint, CallKind> = {
  read: "compute",
  search: "compute",
  fetch: "compute",
  execute: "compute",
  edit: "effect",
  think: "meta",
  other: "compute",
};

export function describeTool(
  name: string,
  input: Input,
  toolkit?: readonly ToolkitEntry[],
  hint?: ToolKindHint,
): ToolInfo {
  const entry = toolkitEntryFor(name, input, toolkit);
  if (entry) return fromEntry(entry, name, input);
  const d = BUILTINS[name];
  if (d) {
    return {
      role: d.role,
      kind: typeof d.kind === "function" ? d.kind(input) : d.kind,
      label: d.label(input, name) || humanize(name),
      detail: d.detail?.(input) ?? "",
      ...(d.target ? { target: d.target(input) } : {}),
      ...(d.extra ? { extra: d.extra(input) } : {}),
    };
  }
  const mcp = splitMcpName(name);
  if (mcp)
    return {
      role: "call",
      kind: "integration",
      label: humanize(mcp.tool),
      detail: summarizeInput(input),
      server: mcp.server,
    };
  return {
    role: "call",
    kind: hint ? HINT_KIND[hint] : "compute",
    label: humanize(name),
    detail: summarizeInput(input),
  };
}

export function describeResult(
  name: string,
  input: Input,
  r: { text: string; structured: unknown; isError: boolean },
  info?: ToolInfo,
  toolkit?: readonly ToolkitEntry[],
): ResultInfo {
  const entry = toolkitEntryFor(name, input, toolkit);
  if (entry && !r.isError) {
    const root = { input, result: r.structured ?? parseJson(r.text) };
    const summary = entry.summary ? renderTemplate(entry.summary, root) : "";
    const urls = entryLinks(entry, root);
    return { summary: summary || clip(firstLine(r.text), 90), ...(urls.length ? { urls } : {}) };
  }
  const d = BUILTINS[name];
  const described = d?.result?.(r, input, info);
  if (r.isError)
    return {
      summary: clip(firstLine(r.text) || "failed", 90),
      ...(described?.extra ? { extra: described.extra } : {}),
    };
  return described ?? { summary: clip(firstLine(r.text), 90) };
}

/** MCP tools usually return JSON as text; templates read it like a structured result. */
export function parseJson(text: string): unknown {
  const t = text.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

/** Input as kept in state: long strings clipped, since state is cloned for every replay checkpoint. */
export function liteInput(input: Input, max = 4000): Input {
  const out: Input = {};
  for (const [k, v] of Object.entries(input))
    out[k] = typeof v === "string" && v.length > max ? `${v.slice(0, max)}…` : v;
  return out;
}
