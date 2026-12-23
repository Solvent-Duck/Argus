// The documents agents work on: files in a repository and tickets in its tracker. A session's events say which ones it
// read and wrote, and with what text, so the fleet can draw each where it lives, go to the one being worked on, and show
// it being rewritten. Any provider's events will do.

import type { AgentEvent, ArgusDrafting } from "./events.ts";
import type { FleetSession } from "./fleet.ts";
import { draftDiff } from "./objects.ts";
import type { RepoGroup } from "./repo.ts";
import { basename, textOf } from "./text.ts";

/** One time an agent read or wrote a document. */
export interface DocTouch {
  /** a file's path in its repository, or a ticket's id ("ARG-61") */
  file?: string;
  ticket?: string;
  /** the call that did it */
  call: string;
  act: "read" | "write";
  status: "running" | "done" | "failed";
  /** on the session's clock */
  t: number;
  title?: string;
  url?: string;
  /** all of the new text, or the passages it changed */
  whole?: string;
  edits?: { before: string; after: string }[];
  /** the text before it, where the call's result or an earlier one says */
  was?: string;
  /** still being typed: the text so far */
  typing?: boolean;
}
/** The same, as a session's summary carries it: which document and when, without the text. */
export interface DocMark {
  file?: string;
  ticket?: string;
  title?: string;
  url?: string;
  act: "read" | "write";
  call: string;
  /** epoch ms */
  t: number;
  /** it has not finished */
  open?: boolean;
}

/** Hooks cut a long text short, and say so at its end. */
const CUT = /… \[\d+ characters\]$/;

type Input = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const obj = (v: unknown): Input => (v && typeof v === "object" && !Array.isArray(v) ? (v as Input) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const TICKET = /^[A-Z][A-Z0-9]{0,9}-[1-9]\d{0,6}$/i;
/** Files that hold secrets are never drawn or served. */
const SECRET = /(^|\/)(\.env(\.(?!example$)[^/]*)?|[^/]*\.(pem|key|p12|pfx)|id_(rsa|ed25519|ecdsa))$/i;
export const isSecretFile = (path: string): boolean => SECRET.test(path);
/** A file someone reads as text rather than runs. */
export const isDocument = (path: string): boolean => /\.(mdx?|markdown|txt|rst|adoc)$/i.test(path);

/** A path in its repository, whichever checkout of it the agent is in; null for one outside it. */
export function pathIn(file: string, at: { cwd?: string | undefined; repo?: string | undefined }): string | null {
  const full = (/^(\/|[A-Za-z]:)/.test(file) ? file : `${at.cwd ?? ""}/${file}`).replace(/\\/g, "/");
  const parts: string[] = [];
  for (const p of full.split("/")) {
    if (p === "..") parts.pop();
    else if (p && p !== ".") parts.push(p);
  }
  const path = `${full.startsWith("/") ? "/" : ""}${parts.join("/")}`;
  for (const root of [at.repo, at.cwd]) {
    const base = root?.replace(/\\/g, "/").replace(/\/+$/, "");
    if (base && path.startsWith(`${base}/`))
      return path.slice(base.length + 1).replace(/^\.claude\/worktrees\/[^/]+\//, "");
  }
  return null;
}

/** The passages a patch changes, one a hunk: what its lines were, and what they become. */
function hunks(patch: string): { before: string; after: string }[] {
  const out: { before: string[]; after: string[] }[] = [];
  let at: (typeof out)[number] | undefined;
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    if (line.startsWith("@@") || line.startsWith("***")) {
      at = undefined;
      continue;
    }
    if (!at) {
      at = { before: [], after: [] };
      out.push(at);
    }
    if (!line.startsWith("+")) at.before.push(line.slice(1));
    if (!line.startsWith("-")) at.after.push(line.slice(1));
  }
  return out
    .map((h) => ({ before: h.before.join("\n"), after: h.after.join("\n") }))
    .filter((h) => h.before !== h.after);
}

type Found = Pick<DocTouch, "file" | "ticket" | "act" | "title" | "whole" | "edits">;

/** The files a patch in Codex's format names, each with its passages. */
function patched(patch: string): Found[] {
  return patch
    .split(/^(?=\*\*\* (?:Add|Update) File: )/m)
    .slice(1)
    .map((part): Found => {
      const [head = "", ...rest] = part.split("\n");
      const body = rest.join("\n");
      const file = head.replace(/^\*\*\* \w+ File: /, "").trim();
      if (!head.startsWith("*** Add")) return { file, act: "write", edits: hunks(body) };
      const lines = rest.filter((l) => l.startsWith("+")).map((l) => l.slice(1));
      return { file, act: "write", whole: lines.join("\n") };
    });
}

/** A ticket's new description, however the tracker's tool takes it: all of it, or as patches. */
function described(v: unknown): Pick<Found, "whole" | "edits"> {
  if (typeof v === "string") return { whole: v };
  const ops = arr(v).map(obj);
  const all = ops.filter((o) => o.type === "replace").at(-1);
  if (all) return { whole: str(all.value) };
  const edits = ops.flatMap((o) => (o.type === "patch" ? hunks(str(o.value)) : []));
  return edits.length ? { edits } : {};
}

/** The documents a call reads or writes; a ticket may still go by the tracker's own long id. */
export function docsOfCall(name: string, input: Input): Found[] {
  const file = str(input.file_path);
  switch (name) {
    case "Read":
      return file ? [{ file, act: "read" }] : [];
    case "Write":
      return file ? [{ file, act: "write", whole: str(input.content) }] : [];
    case "Edit":
    case "MultiEdit": {
      const list = name === "Edit" ? [input] : arr(input.edits).map(obj);
      const edits = list.map((e) => ({ before: str(e.old_string), after: str(e.new_string) }));
      return file ? [{ file, act: "write", edits }] : [];
    }
    case "apply_patch":
      return patched(str(input.command) || str(input.input) || str(input.patch));
  }
  const tool = /^mcp__.+?__(\w+)$/.exec(name)?.[1]?.replace(/[_-]/g, "").toLowerCase();
  if (!tool) return [];
  const id = [input.id, input.issueId, input.issue_id, input.issueIdOrKey, input.identifier, obj(input.issue).id]
    .map(str)
    .find(Boolean);
  if (/^(save|update|edit|create)(jira|linear)?(issue|ticket)$/.test(tool)) {
    const title = str(input.title) || str(input.summary);
    const text = described(input.description ?? input.body);
    // one that has no id yet gets it from the answer
    return [{ ticket: id ?? "", act: "write", ...(title ? { title } : {}), ...text }];
  }
  if (/^(get|read|fetch|retrieve)(jira|linear)?(issue|ticket)$/.test(tool))
    return id ? [{ ticket: id, act: "read" }] : [];
  if (tool === "retrieveentities")
    return arr(input.entities)
      .map(obj)
      .filter((e) => e.type === "Issue" && str(e.id))
      .map((e) => ({ ticket: str(e.id), act: "read" }));
  return [];
}

interface Issue {
  id: string;
  uuid: string;
  title: string;
  url: string;
  description?: string;
}
/** The tickets an answer from a tracker describes, wherever in it they are. */
function issuesIn(v: unknown, depth = 0): Issue[] {
  if (depth > 6) return [];
  if (typeof v === "string") {
    if (!/^\s*[[{]/.test(v)) return [];
    try {
      return issuesIn(JSON.parse(v), depth + 1);
    } catch {
      return []; // words, or cut short
    }
  }
  if (Array.isArray(v)) return v.slice(0, 50).flatMap((x) => issuesIn(x, depth + 1));
  const o = obj(v);
  const id = [o.identifier, o.id, o.key].map(str).find((x) => TICKET.test(x));
  if (!id) return Object.values(o).flatMap((x) => (x && typeof x !== "number" ? issuesIn(x, depth + 1) : []));
  return [
    {
      id: id.toUpperCase(),
      uuid: str(o.id),
      title: str(o.title),
      url: /^https:\/\//.test(str(o.url)) ? str(o.url) : "",
      ...(typeof o.description === "string" ? { description: o.description } : {}),
    },
  ];
}

/** What a session did to documents, folded from its events one at a time. */
export interface DocLog {
  at: { cwd?: string | undefined; repo?: string | undefined };
  /** the last touch of each document, oldest first */
  touches: DocTouch[];
  /** tickets by either id, as the tracker last described them */
  issues: Map<string, Issue>;
}
export const freshDocs = (at: DocLog["at"] = {}): DocLog => ({ at, touches: [], issues: new Map() });

/** How many documents a session is remembered for. */
const KEEP = 24;

function touch(log: DocLog, name: string, input: Input, call: string, t: number, typing: boolean): void {
  for (const f of docsOfCall(name, input)) {
    let { file, ticket } = f;
    if (file !== undefined) {
      const path = pathIn(file, log.at);
      if (!path || isSecretFile(path)) continue;
      file = path;
    }
    const known = ticket ? log.issues.get(ticket.toUpperCase()) : undefined;
    if (ticket !== undefined) ticket = known?.id ?? ticket.toUpperCase();
    const same = (x: DocTouch) => (file !== undefined ? x.file === file : !!ticket && x.ticket === ticket);
    const last = log.touches.find(same);
    // what an earlier look at it said it held
    const was = known?.description ?? (last?.status === "done" && last.act === "write" ? last.whole : last?.was);
    log.touches = log.touches.filter((x) => !same(x) && !(x.call === call && x.typing));
    log.touches.push({
      ...f,
      ...(file !== undefined ? { file } : { ticket: ticket ?? "" }),
      ...(!f.title && (known?.title || last?.title) ? { title: known?.title || last?.title || "" } : {}),
      ...(known?.url || last?.url ? { url: known?.url || last?.url || "" } : {}),
      ...(was !== undefined && f.act === "write" ? { was } : {}),
      call,
      t: typing && last?.call === call ? last.t : t,
      status: "running",
      ...(typing ? { typing } : {}),
    });
    if (log.touches.length > KEEP) log.touches.shift();
  }
}

/** Adds one event to the log, in place. */
export function logDocs(log: DocLog, e: AgentEvent): DocLog {
  const t = e._t ?? 0;
  if (e.type === "argus" && e.subtype === "drafting") {
    const d = e as ArgusDrafting;
    touch(log, d.name, d.input, d.call, t, true);
    return log;
  }
  if (e.type === "result") {
    // a call still open when the turn ends was cut off by it
    log.touches = log.touches.map((x) => (x.status === "running" ? { ...x, status: "done", typing: false } : x));
    return log;
  }
  if (e.type !== "assistant" && e.type !== "user") return log;
  for (const b of arr((e as { message?: { content?: unknown } }).message?.content).map(obj)) {
    if (b.type === "tool_use") touch(log, str(b.name), obj(b.input), str(b.id), t, false);
    if (b.type !== "tool_result" || !log.touches.some((x) => x.call === b.tool_use_id)) continue;
    const structured = (e as { tool_use_result?: unknown }).tool_use_result;
    const mine = (x: DocTouch) => x.call === b.tool_use_id;
    const tickets = log.touches.some((x) => mine(x) && x.ticket !== undefined);
    const found = tickets && !b.is_error ? issuesIn(textOf(b.content)) : [];
    for (const i of found) for (const k of [i.id, i.uuid]) if (k) log.issues.set(k.toUpperCase(), i);
    const original = obj(structured).originalFile;
    log.touches = log.touches.map((x): DocTouch => {
      if (!mine(x)) return x;
      const done = { ...x, status: b.is_error ? ("failed" as const) : ("done" as const), typing: false };
      if (x.file !== undefined)
        return typeof original === "string" && !CUT.test(original) ? { ...done, was: original } : done;
      // named by its long id, or made by this call: the answer says what people call it
      const i = (x.ticket ? log.issues.get(x.ticket) : undefined) ?? (found.length === 1 ? found[0] : undefined);
      if (!i) return done;
      const { title = i.title, url = i.url } = x;
      if (x.act === "read" && i.description !== undefined) done.was = i.description;
      return { ...done, ticket: i.id, ...(title ? { title } : {}), ...(url ? { url } : {}) };
    });
    // a write is what it says now, until it is read again
    for (const x of log.touches) {
      const i = x.ticket && mine(x) && x.status === "done" ? log.issues.get(x.ticket) : undefined;
      if (i && x.act === "write" && x.whole !== undefined)
        for (const k of [i.id, i.uuid]) log.issues.set(k.toUpperCase(), { ...i, description: x.whole });
    }
  }
  return log;
}

/** The marks a session's summary carries; `start` is when its clock began, epoch ms. */
export const docMarks = (log: DocLog, start: number): DocMark[] =>
  log.touches
    // a ticket whose name is not known yet has no place on the canvas
    .filter((x) => x.file !== undefined || TICKET.test(x.ticket ?? ""))
    .map(({ file, ticket, title, url, act, call, t, status }) => ({
      ...(file !== undefined ? { file } : { ticket: ticket ?? "" }),
      ...(title ? { title } : {}),
      ...(url ? { url } : {}),
      act,
      call,
      t: start + t,
      ...(status === "running" ? { open: true } : {}),
    }));

// ---------- the text, before and after ----------

/** A document's text as a touch leaves it; `before` is missing where nobody knows what it held. */
export interface DocText {
  before?: string;
  after: string;
  /** only the passages that changed are known, not the text around them */
  part?: boolean;
}

/** The text of a document around its last touch, given what it holds now where that is known. */
export function docText(x: DocTouch, now?: string): DocText {
  if (x.act === "read") return { after: now ?? x.was ?? "" };
  if (x.whole !== undefined) {
    if (CUT.test(x.whole) && now !== undefined && x.status === "done") return { after: now };
    const before = x.was ?? (now !== x.whole ? now : undefined);
    return { ...(before !== undefined ? { before } : {}), after: x.whole };
  }
  const edits = (x.edits ?? []).filter((e) => e.before || e.after);
  if (!edits.length) return { after: now ?? x.was ?? "" };
  const swap = (text: string | undefined, from: "before" | "after", to: "before" | "after"): string | null => {
    let out = text;
    for (const e of from === "before" ? edits : [...edits].reverse()) {
      if (out === undefined || !e[from] || !out.includes(e[from])) return null;
      const i = out.indexOf(e[from]);
      out = out.slice(0, i) + e[to] + out.slice(i + e[from].length);
    }
    return out ?? null;
  };
  if (x.was !== undefined) {
    const after = swap(x.was, "before", "after");
    if (after !== null) return { before: x.was, after };
  }
  const forth = () => {
    const after = swap(now, "before", "after");
    return after === null ? null : { before: now ?? "", after };
  };
  const back = () => {
    const before = swap(now, "after", "before");
    return before === null ? null : { before, after: now ?? "" };
  };
  // one that is done is in the text already; one under way is not
  const found = x.status === "done" ? (back() ?? forth()) : (forth() ?? back());
  return (
    found ?? {
      before: edits.map((e) => e.before).join("\n\n"),
      after: edits.map((e) => e.after).join("\n\n"),
      part: true,
    }
  );
}

/** A stretch of a document: as it was, new, or on its way out. */
export interface DocRun {
  op: "same" | "add" | "del";
  text: string;
  /** what is being typed ends here */
  caret?: boolean;
}
/** Lines compared one by one, at most: beyond it a stretch is shown as replaced whole. */
const COMPARE = 4_000_000;

/** What changed between two texts, by line. `typing`: the new one is not all there yet. */
export function docRuns({ before, after }: DocText, typing = false): DocRun[] {
  const b = after.split("\n");
  if (before === undefined)
    return after ? [{ op: typing ? "add" : "same", text: after, ...(typing ? { caret: true } : {}) }] : [];
  const a = before ? before.split("\n") : [];
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  let end = 0;
  while (!typing && end < a.length - top && end < b.length - top && a.at(-1 - end) === b.at(-1 - end)) end++;
  const [x, y] = [a.slice(top, a.length - end), b.slice(top, b.length - end)];
  const middle =
    x.length * y.length <= COMPARE && x.length && y.length
      ? draftDiff(x.join("\n"), y.join("\n"))
      : [...x.map((text) => ({ op: "del" as const, text })), ...y.map((text) => ({ op: "add" as const, text }))];
  const lines: { op: DocRun["op"]; text: string }[] = [
    ...a.slice(0, top).map((text) => ({ op: "same" as const, text })),
    ...middle,
    ...a.slice(a.length - end).map((text) => ({ op: "same" as const, text })),
  ];
  // what is still to be typed over is not gone yet: of the last lines out, only as many as have come in for them
  if (typing) {
    let from = lines.length;
    while (from && lines[from - 1]?.op !== "same") from--;
    const last = lines.splice(from);
    const [out, into] = [last.filter((l) => l.op === "del"), last.filter((l) => l.op === "add")];
    const later = out.splice(into.length).map(({ text }) => ({ op: "same" as const, text }));
    lines.push(...out, ...into, ...later);
  }
  const runs: DocRun[] = [];
  for (const l of lines) {
    const last = runs.at(-1);
    if (last?.op === l.op) last.text += `\n${l.text}`;
    else runs.push({ ...l });
  }
  if (typing) {
    const last = runs.findLast((r) => r.op === "add");
    if (last) last.caret = true;
  }
  return runs;
}

export const addedIn = (runs: readonly DocRun[]): number =>
  runs.reduce((n, r) => n + (r.op === "add" ? r.text.length : 0), 0);

/** The runs as they stand when `typed` characters of what is new have been written: old text stays until it is reached. */
export function typeOut(runs: readonly DocRun[], typed: number): DocRun[] {
  let left = typed;
  if (left >= addedIn(runs)) return [...runs];
  const out: DocRun[] = [];
  let here = true;
  for (const r of runs) {
    if (r.op === "add") {
      if (here) out.push({ op: "add", text: r.text.slice(0, left), caret: left < r.text.length });
      here = here && left >= r.text.length;
      left -= r.text.length;
    } else out.push(here || r.op === "same" ? { ...r } : { op: "same", text: r.text });
  }
  return out;
}

// ---------- on the fleet ----------

/** A document as the fleet draws it: the last agent on it, and whether it is on it now. */
export interface DocOn {
  mark: DocMark;
  f: FleetSession;
  now: boolean;
}
/** A call is over in no time: what it touched counts as in hand for this long. */
const IN_HAND_MS = 12_000;

const inHand = (f: FleetSession, m: DocMark, now: number) =>
  f.attention === "active" && (!!m.open || now - m.t < IN_HAND_MS);

/** The last touch of each document in a list of sessions, the ones in hand first, then the latest. */
function lastOf(sessions: readonly FleetSession[], now: number, key: (m: DocMark) => string | undefined): DocOn[] {
  const by = new Map<string, DocOn>();
  for (const f of sessions)
    for (const mark of f.session.docs ?? []) {
      const k = key(mark);
      const had = k === undefined ? undefined : by.get(k);
      if (k !== undefined && (!had || had.mark.t < mark.t)) by.set(k, { mark, f, now: inHand(f, mark, now) });
    }
  return [...by.values()].sort((a, b) => Number(b.now) - Number(a.now) || b.mark.t - a.mark.t);
}

/** The files of a repository worth drawing: those written, and documents that were read. */
export const filesOn = (g: RepoGroup, now: number): DocOn[] =>
  lastOf(g.sessions, now, (m) => (m.file && (m.act === "write" || isDocument(m.file)) ? m.file : undefined));

/** The tickets of a repository its sessions read or wrote, by id. */
export const ticketsOn = (sessions: readonly FleetSession[], now: number): Map<string, DocOn> =>
  new Map(lastOf(sessions, now, (m) => m.ticket || undefined).map((d) => [d.mark.ticket ?? "", d]));

/** Whether following an agent goes to what it touched: documents and tickets. Its code is on its own canvas. */
export const worthFollowing = (m: DocMark): boolean => !!m.ticket || (!!m.file && isDocument(m.file));

export const docName = (m: { file?: string; ticket?: string }): string => m.ticket || basename(m.file);

// ---------- text as it is typed ----------

/** The keys that say which document a call is about: until one after them starts, they may not be all there. */
const NAMES = new Set(["file_path", "id", "issueId", "issue_id", "issue", "identifier", "issueIdOrKey"]);

/** A call's input as far as it has been typed, once it says which document it is about; null before that. */
export function draftInput(name: string, json: string): Input | null {
  const input = partialJson(json);
  const last = Object.keys(input ?? {}).at(-1);
  if (!input || !last || NAMES.has(last)) return null;
  return docsOfCall(name, input).some((d) => d.act === "write" && (d.file || d.ticket)) ? input : null;
}

/** An object from the start of its JSON: what is open is closed, and a key without its value is left out. */
export function partialJson(json: string): Input | null {
  const open: string[] = [];
  let quoted = false;
  let escaped = false;
  let whole = { end: 0, close: "" };
  const close = () => [...open].reverse().join("");
  for (let i = 0; i < json.length; i++) {
    const c = json[i] as string;
    if (escaped) escaped = false;
    else if (quoted) {
      if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") {
      open.push(c === "{" ? "}" : "]");
      whole = { end: i + 1, close: close() };
    } else if (c === "}" || c === "]") open.pop();
    else if (c === ",") whole = { end: i, close: close() };
  }
  const text = escaped ? json.slice(0, -1) : json.replace(/\\u[0-9a-f]{0,3}$/i, "");
  for (const s of [`${text}${quoted ? '"' : ""}${close()}`, `${json.slice(0, whole.end)}${whole.close}`]) {
    try {
      return obj(JSON.parse(s));
    } catch {
      // cut in the middle of a key or a word: without it
    }
  }
  return null;
}
