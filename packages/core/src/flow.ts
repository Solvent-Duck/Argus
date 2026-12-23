// What connects a turn to the world around it: what set it off, which of the things it read fed which of its actions,
// and what it set off in turn. The canvas draws a turn as that flow (trigger → sources → actions → output → what comes
// next); this reads it out of what the run already says. A source is linked to an action only where the action names it.

import type { Source, Work } from "./state.ts";
import { promptTitle, unwrapPrompt } from "./text.ts";

// ---------- what set a turn off ----------

export type TriggerKind = "you" | "session" | "agent" | "background" | "ci" | "schedule" | "webhook" | "event";
export interface Trigger {
  kind: TriggerKind;
  /** who or what, in a few words: "You", "Another session", "CI" */
  label: string;
  /** what it said, without anything a provider wrapped around it */
  text: string;
}

/** Tags providers put around prompts that no person wrote, by what sent them. The first match wins. */
const SENDERS: [RegExp, TriggerKind, string][] = [
  [/webhook/i, "webhook", "Webhook"],
  [/(^|[-_])ci([-_]|$)|checks?[-_]event/i, "ci", "CI"],
  [/cron|schedul|wake-?up|routine|(^|[-_])loop/i, "schedule", "Schedule"],
  [/task-notification/i, "background", "Background task"],
  [/side-session|cross-session|agent-message|teammate/i, "session", "Another session"],
  [/^bash-/i, "you", "You ran a command"],
  [/command/i, "you", "You, from the app"],
];

const ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", "#39": "'" };
/** Text that was escaped to sit inside a tag, as it was. */
const unescaped = (s: string): string =>
  s.replace(/&(lt|gt|amp|quot|apos|#39);/g, (_, e: string) => ENTITY[e] ?? "").trim();

/**
 * What set a turn off, from its prompt. `startedBy` is the session that started this one, for its first turn;
 * `asker` the teammate a consult came from.
 */
export function triggerOf(raw: string, from: { startedBy?: string; asker?: string } = {}): Trigger {
  // an event says what happened in a part of its own, among ids and paths that say nothing to a reader
  const told = /<(summary|message|description)>([\s\S]*?)<\/\1>/i.exec(raw)?.[2];
  const text = unwrapPrompt(raw) || unescaped(told ?? "") || promptTitle(raw, 1200);
  if (from.asker) return { kind: "agent", label: from.asker, text };
  if (from.startedBy) return { kind: "session", label: from.startedBy, text };
  if (/^Background \(from the session that started this one\)/.test(raw))
    return { kind: "session", label: "Another session", text };
  // the person's own words, whatever came with them
  if (unwrapPrompt(raw)) return { kind: "you", label: "You", text };
  const tags = [...raw.matchAll(/<([a-z][\w-]*[-_][\w-]*)/gi)].map((m) => m[1] ?? "");
  for (const [re, kind, label] of SENDERS) if (tags.some((t) => re.test(t))) return { kind, label, text };
  return tags.length ? { kind: "event", label: "Event", text } : { kind: "you", label: "You", text };
}

// ---------- what a turn set off ----------

export type NextKind =
  | "session"
  | "background"
  | "schedule"
  | "message"
  | "pr"
  | "push"
  | "deploy"
  | "workflow"
  | "webhook"
  | "waiting";
export interface Next {
  kind: NextKind;
  label: string;
  detail: string;
  /** ids and addresses its result gave, which a later trigger may name */
  refs: string[];
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const REF = /\b(?:task|session|local|wf|agent)_[\w-]{4,}\b|https?:\/\/[^\s"'<>)]+\/(?:pull|issues|runs)\/\d+/g;
/** A shell command without the text in it (documents it feeds in, quoted words), which is not something it ran. */
const ran = (cmd: string): string =>
  cmd
    .replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?\n\s*\1\b/g, "")
    .replace(/'[^']*'|"[^"]*"/g, (q) => (/\s/.test(q) ? "''" : q));
/** Where in a shell command a program can start. */
const AT = String.raw`(?:^|[\n;&|(]|\b(?:then|do)\s)\s*(?:\w+=\S*\s+)*`;
const at = (re: string) => new RegExp(AT + re);
const SHELL: [RegExp, NextKind, (m: RegExpExecArray, cmd: string) => string][] = [
  [at(String.raw`gh\s+pr\s+create\b`), "pr", () => "Opened a pull request"],
  [
    at(String.raw`gh\s+pr\s+merge(?:\s+(\d+))?`),
    "pr",
    (m) => (m[1] ? `Merged pull request ${m[1]}` : "Merged a pull request"),
  ],
  [
    at(String.raw`gh\s+workflow\s+run(?:\s+(\S+))?`),
    "workflow",
    (m) => (m[1] ? `Started ${m[1]}` : "Started a workflow"),
  ],
  [at(String.raw`git\s+(?:-C\s+\S+\s+)?push\b`), "push", () => "Pushed to the remote"],
  [
    at(
      String.raw`(railway\s+up|vercel(?:\s+deploy|\s+--prod)|fly\s+deploy|netlify\s+deploy|wrangler\s+deploy|kubectl\s+apply)\b`,
    ),
    "deploy",
    (m) => `Deployed with ${(m[1] ?? "").split(/\s/)[0]}`,
  ],
];
const COMMIT = at(String.raw`git\s+(?:-[Cc]\s+\S+\s+)*commit\b(?![^\n;&|]*--dry-run)`);
/** A commit's message: after `-m`, quoted or fed in as a document, or in the document given to `-F -`. */
const MESSAGE =
  /\s-[a-z]*m\s*(?:"\$\(cat\s*<<-?\s*['"]?\w+['"]?\n\s*([^\n]+)|"((?:[^"\\]|\\.)*)|'([^']*))|<<-?\s*['"]?\w+['"]?[^\n]*\n\s*([^\n]+)/;

/** The first line of the message of the commit a call made; null when it made none. */
export function commitOf(w: Pick<Work, "status" | "extra" | "label">): string | null {
  if (w.status !== "done" || w.extra?.type !== "command" || !COMMIT.test(ran(w.extra.command))) return null;
  // the last one written: an earlier mention can be inside a document the command feeds in
  const said = w.extra.command.split(/\bgit\s[^\n;&|]*?\bcommit\b/).at(-1) ?? "";
  const m = MESSAGE.exec(said);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? m?.[4] ?? "").trim().split("\n")[0] || w.label;
}
const POST =
  /\bcurl\b[^\n;|]*?(?:-X\s*(?:POST|PUT)|--data\S*|\s-d\s)[^\n;|]*?https?:\/\/([\w.-]+)|\bcurl\b[^\n;|]*?https?:\/\/([\w.-]+)[^\n;|]*?(?:-X\s*(?:POST|PUT)|--data\S*|\s-d\s)/;
const LOCAL = /^(localhost|127\.|0\.0\.0\.0)/;

/** What a finished call set going beyond the turn: a session, background work, a pull request, a schedule… */
export function nextOf(
  w: Pick<Work, "tool" | "status" | "out" | "extra" | "label">,
  input: Record<string, unknown> = {},
): Next[] {
  if (w.status === "failed") return [];
  const name = w.tool.split("__").at(-1) ?? w.tool;
  const refs = [...new Set(w.out.match(REF) ?? [])];
  const one = (kind: NextKind, label: string, detail = ""): Next[] => [{ kind, label, detail, refs }];
  if (/^(start_session|create_session|move_to_cloud)$/.test(name))
    return one("session", str(input.title) || str(input.name) || "Started a session", str(input.target));
  if (/^(ScheduleWakeup|CronCreate|RemoteTrigger|create_scheduled_task|create_trigger)$/.test(name))
    return input.stop
      ? []
      : one(
          "schedule",
          str(input.reason) || str(input.name) || str(input.description) || "Scheduled a run",
          str(input.cron),
        );
  if (/^(SendMessage|send_message)$/.test(name))
    return one("message", str(input.summary) || "Sent a message", str(input.to) || str(input.session_id));
  if (w.extra?.type !== "command") return [];
  const cmd = ran(w.extra.command);
  const out: Next[] = [];
  // its id is what the notice that it finished will name
  const task = /in background · (\S+)/.exec(w.out)?.[1];
  if (w.extra.background)
    out.push({ kind: "background", label: w.label, detail: "", refs: task ? [...refs, task] : refs });
  for (const [re, kind, label] of SHELL) {
    const m = re.exec(cmd);
    if (m) out.push({ kind, label: label(m, cmd), detail: refs.find((r) => r.startsWith("http")) ?? "", refs });
  }
  const m = POST.exec(cmd);
  const host = m?.[1] ?? m?.[2] ?? "";
  if (host && !LOCAL.test(host)) out.push({ kind: "webhook", label: `Called ${host}`, detail: "", refs });
  return out;
}

// ---------- what fed what ----------

/** What an action names, to look for a source in: its file, its command, the addresses it points at. */
const names = (w: Work): string =>
  [
    w.detail,
    w.extra?.type === "diff" ? w.extra.file : "",
    w.extra?.type === "command" ? w.extra.command : "",
    ...(w.urls ?? []),
  ].join("\n");

/** For each source, the first action after it that names it, by position in `steps`, or -1. */
export function namedBy(
  sources: readonly Pick<Source, "url" | "t">[],
  steps: readonly { t: number; work: Work | null }[],
): number[] {
  const hay = steps.map((s) => (s.work ? names(s.work) : ""));
  return sources.map((s) => {
    const t = s.t ?? 0;
    const path = s.url.startsWith("file:") ? s.url.slice(5) : s.url;
    const base = s.url.startsWith("file:") ? (path.split("/").pop() ?? "") : "";
    // a file is named by its path, or by its own name where that is distinctive enough to mean it
    return steps.findIndex(
      (x, i) => x.t >= t && !!hay[i] && (hay[i]?.includes(path) || (base.length > 6 && hay[i]?.includes(`/${base}`))),
    );
  });
}
