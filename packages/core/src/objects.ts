// Objects: the things work is about, with fixed schemas and fixed looks, so a company card or a red flag reads the
// same everywhere. Views (view.ts) are flexible by design; objects deliberately are not. The agent fills them with
// `present_entities`, `present_findings` and `present_message` on the argus server. List objects take items keyed
// by id, so the agent adds or revises a few without resending the rest. Pure data, like the other visuals: the
// adapter folds a call into `RunState.visuals` once it succeeds, merging it into the list with the same id.

import { z } from "zod";
import { REF_RE, visualId } from "./visual.ts";

export const ENTITIES_TOOL = "mcp__argus__present_entities";
export const FINDINGS_TOOL = "mcp__argus__present_findings";
export const MESSAGE_TOOL = "mcp__argus__present_message";

export const ENTITY_KINDS = ["company", "person", "fund", "product"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];
/** Worst first. */
export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const FINDING_STATUS = ["open", "mitigated"] as const;
export type FindingStatus = (typeof FINDING_STATUS)[number];
export const CHANNELS = ["email", "slack", "sms", "linkedin", "other"] as const;
export type Channel = (typeof CHANNELS)[number];
export const MESSAGE_STATUS = ["draft", "needs-approval", "sent"] as const;
export type MessageStatus = (typeof MESSAGE_STATUS)[number];

/** Items kept per list; a call that would go past it is told so. */
export const MAX_ITEMS = 60;

const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.string().trim().max(500).regex(REF_RE, "ref must be an http(s) URL or tool:<tool_use id>");
const refs = z
  .array(ref)
  .max(5)
  .optional()
  .describe("Where this came from: URLs you read, or tool:<tool_use id> for a result you computed");

const listCommon = {
  id: visualId.describe("Stable id of the list. Call again with it to add or revise items; send only what changed"),
  title: text(100).describe("Headline: what the list shows, e.g. 'Five qualified targets'"),
  note: text(240).optional().describe("Optional footnote, such as the criteria or a caveat"),
  deliverable: visualId.optional().describe("The id you gave begin_task, to place this in that deliverable"),
  remove: z.array(visualId).max(MAX_ITEMS).optional().describe("Item ids to drop from the list"),
};

const entityItem = z.strictObject({
  id: visualId.describe("Stable id of the item, e.g. a domain or a slug of the name"),
  kind: z.enum(ENTITY_KINDS).default("company"),
  name: text(80),
  subtitle: text(80).optional().describe("One line under the name: a sector, a role and employer, a strategy"),
  attributes: z
    .record(z.string().trim().min(1).max(24), z.union([z.string().trim().min(1).max(80), z.number()]))
    .optional()
    .describe("Up to 4 short facts, e.g. {HQ: 'Austin', Revenue: '$40M', Employees: 220}"),
  fit: z
    .strictObject({
      score: z.number().min(0).max(100).describe("0-100: how well it fits what the user asked for"),
      why: text(160).optional().describe("The reason for the score in one line"),
    })
    .optional(),
  refs,
});

export const entitiesShape = {
  ...listCommon,
  items: z
    .array(entityItem)
    .max(MAX_ITEMS)
    .describe("Companies, people, funds or products, keyed by id. A known id revises that item"),
};
const entitiesSchema = z.strictObject(entitiesShape).superRefine((v, ctx) => {
  if (!v.items.length && !v.remove?.length)
    ctx.addIssue({ code: "custom", path: ["items"], message: "give at least one item, or ids to remove" });
  v.items.forEach((it, i) => {
    if (Object.keys(it.attributes ?? {}).length > 4)
      ctx.addIssue({
        code: "custom",
        path: ["items", i, "attributes"],
        message: "at most 4 attributes; keep the few that decide fit",
      });
  });
  dupes(v.items, ctx);
});

const findingItem = z.strictObject({
  id: visualId.describe("Stable id of the finding"),
  severity: z.enum(SEVERITIES).describe("critical, high, medium, low or info"),
  statement: text(240).describe("The finding in one or two sentences a reader can act on"),
  area: text(40).optional().describe("Where it sits, e.g. a workstream: 'Commercial', 'Regulatory'"),
  status: z.enum(FINDING_STATUS).default("open").describe("open, or mitigated once it is addressed"),
  evidence: refs,
});

export const findingsShape = {
  ...listCommon,
  items: z
    .array(findingItem)
    .max(MAX_ITEMS)
    .describe("Risks, issues or red flags, keyed by id. A known id revises that finding"),
};
const findingsSchema = z.strictObject(findingsShape).superRefine((v, ctx) => {
  if (!v.items.length && !v.remove?.length)
    ctx.addIssue({ code: "custom", path: ["items"], message: "give at least one finding, or ids to remove" });
  dupes(v.items, ctx);
});

export const messageShape = {
  id: visualId.describe("Stable id of the message. Call again with it to revise the draft"),
  title: text(100).optional().describe("Headline; defaults to the subject"),
  deliverable: visualId.optional().describe("The id you gave begin_task, to place this in that deliverable"),
  channel: z.enum(CHANNELS).default("email"),
  to: z.array(text(120)).min(1).max(20).describe("Recipients: email addresses, handles or channel names"),
  cc: z.array(text(120)).max(20).optional(),
  subject: text(160).optional().describe("Required for email"),
  ask: text(200).describe("The one thing you want from the recipient, in a line"),
  deadline: text(40).optional().describe("When you need it by, e.g. 'Thu Oct 22'"),
  tone: text(30).optional().describe("e.g. 'warm', 'formal', 'brief'"),
  status: z
    .enum(MESSAGE_STATUS)
    .default("draft")
    .describe("draft while you write it; needs-approval when it is ready for the user; it turns sent once sent"),
  body: text(6000).describe("The full message as it will be sent"),
};
const messageSchema = z.strictObject(messageShape).superRefine((v, ctx) => {
  if (v.channel === "email" && !v.subject)
    ctx.addIssue({ code: "custom", path: ["subject"], message: "an email needs a subject" });
});

function dupes(items: { id: string }[], ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  items.forEach((it, i) => {
    if (seen.has(it.id))
      ctx.addIssue({ code: "custom", path: ["items", i, "id"], message: `"${it.id}" is used twice` });
    seen.add(it.id);
  });
}

export type EntityItem = z.output<typeof entityItem> & {
  /** when it was added or last revised */
  t: number;
};
export type FindingItem = z.output<typeof findingItem> & { t: number };

/** A list of companies, people, funds or products, each with an optional fit score. */
export interface EntityVisual {
  kind: "entity";
  id: string;
  /** objects are not views; kept so code can read `visual.view` on any visual */
  view?: undefined;
  title: string;
  note?: string;
  deliverable?: string;
  items: EntityItem[];
  /** item ids a call drops; consumed by the merge, never on a shown visual */
  remove?: string[];
}

/** Risks, issues and red flags, each with a severity. */
export interface FindingVisual {
  kind: "finding";
  id: string;
  /** objects are not views; kept so code can read `visual.view` on any visual */
  view?: undefined;
  title: string;
  note?: string;
  deliverable?: string;
  items: FindingItem[];
  remove?: string[];
}

/** A message the agent drafted, as an envelope: who it is to, the subject and, above all, the ask. */
export interface MessageVisual {
  kind: "message";
  id: string;
  /** objects are not views; kept so code can read `visual.view` on any visual */
  view?: undefined;
  title: string;
  note?: string;
  deliverable?: string;
  channel: Channel;
  to: string[];
  cc: string[];
  subject?: string;
  ask: string;
  deadline?: string;
  tone?: string;
  status: MessageStatus;
  /** empty when folded away (on a Board tile) */
  body: string;
  /** the body of the draft before the latest revision, if it changed */
  previous?: string;
}

export type ObjectVisual = EntityVisual | FindingVisual | MessageVisual;
export type ObjectKind = ObjectVisual["kind"];

const TOOL_KIND: Record<string, ObjectKind> = {
  [ENTITIES_TOOL]: "entity",
  [FINDINGS_TOOL]: "finding",
  [MESSAGE_TOOL]: "message",
};

/** The object a tool name presents, or null if it is not one of ours. */
export function objectKindOfTool(name: string): ObjectKind | null {
  return TOOL_KIND[name] ?? null;
}

export const isObject = (v: { kind: string }): v is ObjectVisual =>
  v.kind === "entity" || v.kind === "finding" || v.kind === "message";

export type ParseObject = { ok: true; visual: ObjectVisual } | { ok: false; error: string };

/**
 * Validates an object tool's input. On failure `error` is written for the agent to read and fix its call: one line
 * per problem, as `path: message`. Items come back stamped with `t`.
 */
export function parseObject(kind: ObjectKind, input: unknown, t = 0): ParseObject {
  const r = (kind === "entity" ? entitiesSchema : kind === "finding" ? findingsSchema : messageSchema).safeParse(input);
  if (!r.success) {
    const lines = r.error.issues.slice(0, 6).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    if (r.error.issues.length > lines.length) lines.push(`…and ${r.error.issues.length - lines.length} more`);
    return { ok: false, error: lines.join("\n") };
  }
  if (kind === "message") {
    const m = r.data as z.output<typeof messageSchema>;
    const { cc, title, ...rest } = m;
    return {
      ok: true,
      visual: { ...rest, kind, title: title ?? m.subject ?? `To ${m.to.join(", ")}`.slice(0, 100), cc: cc ?? [] },
    };
  }
  const l = r.data as z.output<typeof entitiesSchema> | z.output<typeof findingsSchema>;
  const items = l.items.map((it) => ({ ...it, t }));
  return { ok: true, visual: { ...l, kind, items } as ObjectVisual };
}

/**
 * Folds a call into the object it revises. Lists merge by item id: a known id is replaced in place, a new one is
 * appended, `remove` drops ids, and the list keeps at most `MAX_ITEMS`. A message keeps the body it replaced as
 * `previous`, so the approver sees what changed. Pure: returns a new visual.
 */
export function mergeObject(prev: ObjectVisual | undefined, next: ObjectVisual, t: number): ObjectVisual {
  if (next.kind === "message") {
    const before = prev?.kind === "message" ? prev : undefined;
    const previous = before && before.body !== next.body ? before.body : before?.previous;
    return { ...next, ...(previous ? { previous } : {}) };
  }
  const { remove, ...rest } = next;
  const drop = new Set(remove ?? []);
  const base = prev && prev.kind === next.kind ? (prev.items as typeof next.items) : [];
  const items = base.filter((x) => !drop.has(x.id)).map((x) => ({ ...x }));
  for (const it of next.items) {
    const i = items.findIndex((x) => x.id === it.id);
    const stamped = { ...it, t };
    if (i >= 0) items[i] = stamped;
    else if (items.length < MAX_ITEMS) items.push(stamped);
  }
  return { ...rest, items } as ObjectVisual;
}

/** What a merge did, for the tool result: "Added 2, revised 1 (5 in the list)". */
export function mergeSummary(before: Set<string>, next: Extract<ObjectVisual, { items: unknown }>): string {
  const added = next.items.filter((x) => !before.has(x.id)).length;
  const revised = next.items.length - added;
  const removed = (next.remove ?? []).filter((id) => before.has(id)).length;
  const after = new Set(before);
  for (const id of next.remove ?? []) after.delete(id);
  for (const x of next.items) after.add(x.id);
  const parts = [added && `added ${added}`, revised && `revised ${revised}`, removed && `removed ${removed}`].filter(
    Boolean,
  ) as string[];
  const head = parts.join(", ") || "no change";
  return `${head[0]?.toUpperCase()}${head.slice(1)} (${Math.min(after.size, MAX_ITEMS)} in the list)${after.size > MAX_ITEMS ? `; only the first ${MAX_ITEMS} are kept` : ""}`;
}

// ---------- order ----------

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/** Entities by fit, best first; unscored ones keep their order after the scored ones. */
export function entityOrder(items: readonly EntityItem[]): EntityItem[] {
  return items
    .map((x, i) => ({ x, i }))
    .sort((a, b) => (b.x.fit?.score ?? -1) - (a.x.fit?.score ?? -1) || a.i - b.i)
    .map((e) => e.x);
}

/** Findings worst first: open before mitigated, then by severity, then in the agent's order. */
export function findingOrder(items: readonly FindingItem[]): FindingItem[] {
  return items
    .map((x, i) => ({ x, i }))
    .sort(
      (a, b) =>
        (a.x.status === "mitigated" ? 1 : 0) - (b.x.status === "mitigated" ? 1 : 0) ||
        SEVERITY_RANK[a.x.severity] - SEVERITY_RANK[b.x.severity] ||
        a.i - b.i,
    )
    .map((e) => e.x);
}

/** Counts by severity of the open findings. */
export function severityCounts(items: readonly FindingItem[]): Record<Severity, number> {
  const out = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const x of items) if (x.status !== "mitigated") out[x.severity]++;
  return out;
}

const PLURAL: Record<EntityKind, [string, string]> = {
  company: ["company", "companies"],
  person: ["person", "people"],
  fund: ["fund", "funds"],
  product: ["product", "products"],
};

/**
 * What changed in an object after `since`, in words for the Board's since-you-looked chip: "+3 findings, 1 critical",
 * "+2 companies", "draft revised", "sent". Null when nothing did.
 */
export function objectDelta(v: ObjectVisual, since: number, changedT: number): string | null {
  if (changedT <= since) return null;
  if (v.kind === "message") return v.status === "sent" ? "message sent" : "draft revised";
  const fresh = (v.items as (EntityItem | FindingItem)[]).filter((x) => x.t > since);
  if (!fresh.length) return v.kind === "finding" ? "findings revised" : "list revised";
  const n = fresh.length;
  if (v.kind === "finding") {
    const critical = (fresh as FindingItem[]).filter((x) => x.severity === "critical").length;
    return `+${n} finding${n === 1 ? "" : "s"}${critical ? `, ${critical} critical` : ""}`;
  }
  const kinds = new Set((fresh as EntityItem[]).map((x) => x.kind));
  const [one, many] = kinds.size === 1 ? PLURAL[[...kinds][0] as EntityKind] : ["entry", "entries"];
  return `+${n} ${n === 1 ? one : many}`;
}

// ---------- messages as permissions ----------

/** Recipient-like fields a send tool may take, each a string, a comma-separated list or an array. */
const TO_KEYS = ["to", "recipients", "recipient", "email", "emails", "channel", "user", "users"];
const CC_KEYS = ["cc", "bcc"];
const SUBJECT_KEYS = ["subject", "title", "topic"];

const norm = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/^.*<([^>]+)>.*$/, "$1")
    .replace(/^[#@]/, "");

function addresses(input: Record<string, unknown>, keys: string[]): Set<string> {
  const out = new Set<string>();
  const add = (v: unknown): void => {
    if (typeof v === "string") {
      for (const p of v.split(/[,;]/)) if (p.trim()) out.add(norm(p));
    } else if (Array.isArray(v)) v.forEach(add);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      add(o.email ?? o.address ?? o.name ?? o.id);
    }
  };
  for (const k of keys) add(input[k]);
  return out;
}

const subjectOf = (input: Record<string, unknown>): string | undefined => {
  for (const k of SUBJECT_KEYS) if (typeof input[k] === "string" && input[k]) return norm(input[k] as string);
  return undefined;
};

/**
 * Whether a tool call sends this message: every recipient the call names is one of the message's (to or cc), it
 * names at least one of the message's `to`, and the subjects agree when both have one. The agent's own tools never
 * count. Used to draw the envelope on the send's permission card and to mark the message sent when the call succeeds.
 */
export function sendsMessage(tool: string, input: Record<string, unknown>, m: MessageVisual): boolean {
  if (tool.startsWith("mcp__argus__")) return false;
  const to = addresses(input, TO_KEYS);
  if (!to.size) return false;
  const mine = new Set([...m.to, ...m.cc].map(norm));
  const all = [...to, ...addresses(input, CC_KEYS)];
  if (!all.every((a) => mine.has(a))) return false;
  if (!m.to.some((a) => to.has(norm(a)))) return false;
  const subject = subjectOf(input);
  if (m.subject && subject && norm(m.subject) !== subject) return false;
  // an email send must carry the subject it was drafted with
  if (m.subject && !subject && m.channel === "email") return false;
  return true;
}

/** The text a send call carries, from its first body-like field; undefined when it has none. */
export function sendBody(input: Record<string, unknown>): string | undefined {
  for (const k of ["body", "text", "message", "content", "html"]) if (typeof input[k] === "string") return input[k];
  return undefined;
}

/**
 * Whether a send would deliver something other than the draft shown: a body that differs (ignoring surrounding and
 * trailing whitespace on lines). The permission card then warns and shows the difference, so the envelope never
 * stands in for words that are not being sent.
 */
export function sendDiffers(input: Record<string, unknown>, m: MessageVisual): boolean {
  const body = sendBody(input);
  if (body === undefined) return false;
  const clean = (s: string) =>
    s
      .split("\n")
      .map((l) => l.trimEnd())
      .join("\n")
      .trim();
  return clean(body) !== clean(m.body);
}

/** The latest message object a tool call sends, if any. */
export function messageSentBy<V extends { visual: { kind: string } }>(
  visuals: readonly V[],
  tool: string,
  input: Record<string, unknown>,
): V | undefined {
  return visuals.findLast((x) => x.visual.kind === "message" && sendsMessage(tool, input, x.visual as MessageVisual));
}

/** A line diff of two drafts: each line of the new one marked kept or added, and the old lines that were dropped. */
export function draftDiff(before: string, after: string): { op: "same" | "add" | "del"; text: string }[] {
  const a = before.split("\n");
  const b = after.split("\n");
  // longest common subsequence over lines; drafts are short
  const n = a.length;
  const m = b.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      (L[i] as number[])[j] =
        a[i] === b[j]
          ? ((L[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((L[i + 1] as number[])[j] as number, (L[i] as number[])[j + 1] as number);
  const out: { op: "same" | "add" | "del"; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: "same", text: b[j] as string });
      i++;
      j++;
    } else if (((L[i + 1] as number[])[j] as number) >= ((L[i] as number[])[j + 1] as number))
      out.push({ op: "del", text: a[i++] as string });
    else out.push({ op: "add", text: b[j++] as string });
  }
  while (i < n) out.push({ op: "del", text: a[i++] as string });
  while (j < m) out.push({ op: "add", text: b[j++] as string });
  return out;
}

/** The system-prompt addendum for objects. */
export const OBJECT_INSTRUCTIONS = [
  "For the things the work is about, use objects, which always look the same: mcp__argus__present_entities for companies, people, funds or products (with a fit score 0-100 and why, when you are screening), mcp__argus__present_findings for risks, issues and red flags (with a severity), and mcp__argus__present_message for a message you will send (recipients, subject, the ask in one line, and the body).",
  "List items are keyed by id: call again with only the new or changed items. Present a message before you send it, so the person approving the send sees the envelope.",
].join(" ");
