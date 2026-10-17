// `produces`: a toolkit entry can say that an integration call's result is itself a deliverable object or view,
// so work the agent does through its own tools (an email draft, a CRM search, a sourcing database, a spreadsheet)
// fills the Board without the agent restating it. Like the rest of a toolkit entry it is data: paths into the
// call's input and result, templates over them, and fixed choices. The mapping builds the same input the agent's
// own `present_*` tool would take, so it goes through the same validation, merging and provenance (each value cites
// the call that produced it as `tool:<id>`). Nothing is evaluated.

import { z } from "zod";
import { CHANNELS, ENTITIES_TOOL, ENTITY_KINDS, FINDINGS_TOOL, MESSAGE_STATUS, MESSAGE_TOOL } from "./objects.ts";
import { getPath, renderTemplate } from "./paths.ts";
import { FIELD_TYPES, INTENTS, MARKS, VIEW_TOOL } from "./view.ts";

const STEP = String.raw`(\.[A-Za-z0-9_ -]+|\[\d+\])*`;
/** A path into the call: `input.to`, `result.companies[0].name`. */
const valuePath = z
  .string()
  .max(80)
  .regex(new RegExp(`^(input|result)${STEP}$`), "a path like input.to or result.items");
/** A path into one item of a list, or into the call: `item.name`, `item.address.city`, `input.query`. */
const itemPath = z
  .string()
  .max(80)
  .regex(new RegExp(`^(item|input|result)${STEP}$`), "a path like item.name, or input.<field> / result.<field>");
const template = (path: z.ZodString, hint: string) =>
  z
    .string()
    .max(160)
    .refine((s) => [...s.matchAll(/\{([^}]*)\}/g)].every((m) => path.safeParse(m[1]?.trim()).success), {
      message: `placeholders must be ${hint}`,
    });
const callTemplate = template(valuePath, "{input.<field>} or {result.<field>}");
const itemTemplate = template(itemPath, "{item.<field>}, {input.<field>} or {result.<field>}");
const listId = z
  .string()
  .regex(/^[\w.:-]{1,64}$/, "1-64 letters, digits and _ . : -")
  .describe("A fixed id: calls that produce the same id add to one list instead of starting another");

const messageProduce = z.strictObject({
  object: z.literal("message"),
  /** template for the draft's id, e.g. "{result.id}", so a revised draft replaces its envelope; else one per call */
  id: callTemplate.optional(),
  channel: z.enum(CHANNELS).optional(),
  to: valuePath.describe("where the recipients are: a string or a list"),
  cc: valuePath.optional(),
  subject: callTemplate.optional(),
  ask: callTemplate.describe("the one thing the message asks for, e.g. '{input.subject}' if nothing better exists"),
  body: valuePath.describe("where the full text is"),
  deadline: callTemplate.optional(),
  status: z.enum(MESSAGE_STATUS).default("draft").describe("draft, needs-approval, or sent for a tool that sends"),
});

const listCommon = {
  id: listId.optional(),
  title: callTemplate.describe("headline, e.g. 'CRM · {input.query}'"),
  items: valuePath.describe("where the list is, e.g. result.companies"),
  /** items taken from one call, at most 60 */
  max: z.number().int().min(1).max(60).optional(),
};

const entitiesProduce = z.strictObject({
  object: z.literal("entities"),
  ...listCommon,
  item: z.strictObject({
    id: itemTemplate.optional().describe("a stable id per item, e.g. '{item.domain}'; else the name"),
    kind: z.enum(ENTITY_KINDS).optional(),
    name: itemTemplate,
    subtitle: itemTemplate.optional(),
    attributes: z.record(z.string().trim().min(1).max(24), itemPath).optional().describe("up to 4 label -> path"),
    fit: itemPath.optional().describe("a 0-100 (or 0-1) score"),
    why: itemTemplate.optional(),
  }),
});

const findingsProduce = z.strictObject({
  object: z.literal("findings"),
  ...listCommon,
  item: z.strictObject({
    id: itemTemplate.optional(),
    severity: itemPath.describe("mapped to critical, high, medium, low or info (P0/blocker, P1/major, P2, P3/minor…)"),
    statement: itemTemplate,
    area: itemTemplate.optional(),
  }),
});

const viewProduce = z.strictObject({
  object: z.literal("view"),
  id: listId.optional(),
  title: callTemplate,
  intent: z.enum(INTENTS),
  mark: z.enum(MARKS).optional(),
  rows: valuePath.describe("where the rows are: a list of records, e.g. result.values"),
  fields: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(40),
        type: z.enum(FIELD_TYPES),
        unit: z.string().trim().min(1).max(12).optional(),
        scale: z.array(z.string().trim().min(1).max(40)).min(2).max(12).optional(),
        value: itemPath.describe("where this field is in each row, e.g. item.revenue or item[2]"),
      }),
    )
    .min(1)
    .max(8),
});

export const producesSchema = z.discriminatedUnion("object", [
  messageProduce,
  entitiesProduce,
  findingsProduce,
  viewProduce,
]);
export type Produces = z.output<typeof producesSchema>;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const safeId = (s: string, fallback: string) => {
  const id = s
    .replace(/[^\w.:-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return id || fallback;
};
const strings = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [v])
    .map((x) =>
      typeof x === "string"
        ? x
        : x && typeof x === "object" && "email" in x
          ? String((x as { email: unknown }).email)
          : x && typeof x === "object" && "address" in x
            ? String((x as { address: unknown }).address)
            : "",
    )
    .map((x) => x.trim())
    .filter(Boolean);

/** Common names for severity, mapped onto the five the canvas uses. */
export function normalizeSeverity(v: unknown): "critical" | "high" | "medium" | "low" | "info" {
  const s = String(v ?? "")
    .trim()
    .toLowerCase();
  if (/^(critical|blocker|urgent|p0|sev ?[01]|highest|red)$/.test(s)) return "critical";
  if (/^(high|major|p1|sev ?2|important)$/.test(s)) return "high";
  if (/^(medium|moderate|normal|p2|sev ?3|amber|yellow)$/.test(s)) return "medium";
  if (/^(low|minor|trivial|p3|p4|sev ?[45]|lowest|green)$/.test(s)) return "low";
  return "info";
}

type Root = { input?: unknown; result?: unknown };

/**
 * The `present_*` call an integration call stands for, or null when its result does not have what the mapping
 * names. `callId` is the call's tool_use id: produced values cite it.
 */
export function produce(
  p: Produces,
  root: Root,
  callId: string,
): { tool: string; input: Record<string, unknown> } | null {
  const cite = `tool:${callId}`;
  const fallbackId = safeId(`tk-${callId}`, "tk");
  if (p.object === "message") {
    const to = strings(getPath(root, p.to));
    const body = getPath(root, p.body);
    const ask = renderTemplate(p.ask, root);
    if (!to.length || typeof body !== "string" || !body.trim() || !ask) return null;
    const subject = p.subject ? renderTemplate(p.subject, root) : "";
    const deadline = p.deadline ? renderTemplate(p.deadline, root) : "";
    const cc = p.cc ? strings(getPath(root, p.cc)) : [];
    const channel = p.channel ?? "email";
    return {
      tool: MESSAGE_TOOL,
      input: {
        id: p.id ? safeId(renderTemplate(p.id, root), fallbackId) : fallbackId,
        channel,
        to: to.slice(0, 20).map((x) => clip(x, 120)),
        ...(cc.length ? { cc: cc.slice(0, 20).map((x) => clip(x, 120)) } : {}),
        // an email needs a subject; fall back to the ask
        ...(subject || channel === "email" ? { subject: clip(subject || ask, 160) } : {}),
        ask: clip(ask, 200),
        ...(deadline ? { deadline: clip(deadline, 40) } : {}),
        status: p.status,
        body: clip(body, 6000),
      },
    };
  }

  const list = getPath(root, p.object === "view" ? p.rows : p.items);
  if (!Array.isArray(list) || !list.length) return null;
  const rows = list.slice(0, p.object === "view" ? 500 : (p.max ?? 20));
  const each = (item: unknown): Root & { item: unknown } => ({ ...root, item });
  const id = p.id ?? fallbackId;
  const title = clip(renderTemplate(p.title, root) || "From an integration", 100);

  if (p.object === "view") {
    const fields = p.fields.map(({ value, ...f }) => f);
    const data = rows.map((item) => {
      const r: Record<string, unknown> = { ref: cite };
      for (const f of p.fields) {
        let v = getPath(each(item), f.value);
        if (f.type === "quantitative" && typeof v === "string") v = Number(v.replace(/[,\s$%]/g, ""));
        if (typeof v === "number" && !Number.isFinite(v)) v = null;
        r[f.name] = v === undefined ? null : typeof v === "string" ? clip(v, 120) : v;
      }
      return r;
    });
    return {
      tool: VIEW_TOOL,
      input: { id, title, intent: p.intent, ...(p.mark ? { mark: p.mark } : {}), fields, rows: data },
    };
  }

  const seen = new Set<string>();
  const items = rows.flatMap((item): Record<string, unknown>[] => {
    const r = each(item);
    if (p.object === "entities") {
      const name = clip(renderTemplate(p.item.name, r), 80);
      if (!name) return [];
      const itemId = safeId(p.item.id ? renderTemplate(p.item.id, r) : name.toLowerCase(), `i${seen.size}`);
      if (seen.has(itemId)) return [];
      seen.add(itemId);
      const attributes = Object.fromEntries(
        Object.entries(p.item.attributes ?? {})
          .slice(0, 4)
          .map(([k, path]) => [k, getPath(r, path)] as const)
          .filter(([, v]) => typeof v === "number" || (typeof v === "string" && v.trim()))
          .map(([k, v]) => [k, typeof v === "string" ? clip(v.trim(), 40) : v]),
      );
      const raw = p.item.fit ? Number(getPath(r, p.item.fit)) : Number.NaN;
      const score = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw <= 1 ? raw * 100 : raw)) : null;
      const why = p.item.why ? clip(renderTemplate(p.item.why, r), 160) : "";
      const subtitle = p.item.subtitle ? clip(renderTemplate(p.item.subtitle, r), 80) : "";
      return [
        {
          id: itemId,
          ...(p.item.kind ? { kind: p.item.kind } : {}),
          name,
          ...(subtitle ? { subtitle } : {}),
          ...(Object.keys(attributes).length ? { attributes } : {}),
          ...(score !== null ? { fit: { score: Math.round(score), ...(why ? { why } : {}) } } : {}),
          refs: [cite],
        },
      ];
    }
    const statement = clip(renderTemplate(p.item.statement, r), 240);
    if (!statement) return [];
    const itemId = safeId(
      p.item.id ? renderTemplate(p.item.id, r) : `f${seen.size}-${statement.slice(0, 20)}`,
      `f${seen.size}`,
    );
    if (seen.has(itemId)) return [];
    seen.add(itemId);
    const area = p.item.area ? clip(renderTemplate(p.item.area, r), 40) : "";
    return [
      {
        id: itemId,
        severity: normalizeSeverity(getPath(r, p.item.severity)),
        statement,
        ...(area ? { area } : {}),
        evidence: [cite],
      },
    ];
  });
  if (!items.length) return null;
  return { tool: p.object === "entities" ? ENTITIES_TOOL : FINDINGS_TOOL, input: { id, title, items } };
}
