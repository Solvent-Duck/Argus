// A form for an MCP elicitation: the server sends a flat JSON schema (the MCP spec's subset: strings with optional
// formats and enums, numbers, integers, booleans, and multi-select enum arrays) and gets back the values.
// Everything the server sends (titles, descriptions, enum labels) is rendered as text.

import { type FormEvent, useState } from "react";

type Json = Record<string, unknown>;
type Value = string | number | boolean | string[];

export interface Field {
  key: string;
  type: "string" | "number" | "integer" | "boolean" | "multi";
  title: string;
  description: string;
  required: boolean;
  /** enum choices with display labels */
  options?: { value: string; label: string }[];
  format?: string;
  min?: number;
  max?: number;
  default?: Value;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});

function choices(p: Json): { value: string; label: string }[] | undefined {
  const names = Array.isArray(p.enumNames) ? p.enumNames.map(String) : [];
  if (Array.isArray(p.enum)) return p.enum.map((v, i) => ({ value: String(v), label: names[i] || String(v) }));
  const one = Array.isArray(p.oneOf) ? p.oneOf : Array.isArray(p.anyOf) ? p.anyOf : null;
  if (one)
    return one
      .map(obj)
      .filter((o) => "const" in o)
      .map((o) => ({ value: String(o.const), label: str(o.title) || String(o.const) }));
  return undefined;
}

/** The fields a requested schema asks for, in order. Anything outside the spec's subset is skipped. */
export function fieldsOf(schema: unknown): Field[] {
  const s = obj(schema);
  const required = new Set(Array.isArray(s.required) ? s.required.map(String) : []);
  const out: Field[] = [];
  for (const [key, raw] of Object.entries(obj(s.properties)).slice(0, 20)) {
    const p = obj(raw);
    const base = { key, title: str(p.title) || key, description: str(p.description), required: required.has(key) };
    const t = str(p.type);
    if (t === "array") {
      const items = obj(p.items);
      const options = choices(items);
      if (!options) continue;
      const d = Array.isArray(p.default) ? p.default.map(String) : undefined;
      out.push({ ...base, type: "multi", options, ...(d ? { default: d } : {}) });
    } else if (t === "boolean") {
      out.push({ ...base, type: "boolean", ...(typeof p.default === "boolean" ? { default: p.default } : {}) });
    } else if (t === "number" || t === "integer") {
      const min = num(p.minimum);
      const max = num(p.maximum);
      const d = num(p.default);
      out.push({
        ...base,
        type: t,
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(d !== undefined ? { default: d } : {}),
      });
    } else if (t === "string") {
      const options = choices(p);
      const min = num(p.minLength);
      const max = num(p.maxLength);
      out.push({
        ...base,
        type: "string",
        ...(options ? { options } : {}),
        ...(str(p.format) ? { format: str(p.format) } : {}),
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(typeof p.default === "string" ? { default: p.default } : {}),
      });
    }
  }
  return out;
}

const INPUT_TYPE: Record<string, string> = { email: "email", uri: "url", date: "date", "date-time": "datetime-local" };

/** Checks values against the fields. Returns the content to send, or the first problem per field. */
export function collect(
  fields: Field[],
  values: Record<string, Value | undefined>,
): { ok: true; content: Json } | { ok: false; errors: Record<string, string> } {
  const content: Json = {};
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const v = values[f.key];
    const empty = v === undefined || v === "" || (Array.isArray(v) && !v.length);
    if (empty) {
      if (f.type === "boolean") content[f.key] = false;
      else if (f.required) errors[f.key] = "Required";
      continue;
    }
    if (f.type === "number" || f.type === "integer") {
      const n = Number(v);
      if (!Number.isFinite(n) || (f.type === "integer" && !Number.isInteger(n))) errors[f.key] = "Enter a number";
      else if (f.min !== undefined && n < f.min) errors[f.key] = `At least ${f.min}`;
      else if (f.max !== undefined && n > f.max) errors[f.key] = `At most ${f.max}`;
      else content[f.key] = n;
    } else if (f.type === "string") {
      const s = String(v);
      if (f.min !== undefined && s.length < f.min) errors[f.key] = `At least ${f.min} characters`;
      else if (f.max !== undefined && s.length > f.max) errors[f.key] = `At most ${f.max} characters`;
      else if (f.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) errors[f.key] = "Enter an email address";
      else if (f.format === "uri" && !/^[a-z][a-z0-9+.-]*:\S+$/i.test(s)) errors[f.key] = "Enter a URL";
      else content[f.key] = f.format === "date-time" && s.length === 16 ? new Date(s).toISOString() : s;
    } else content[f.key] = v;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, content };
}

export function ElicitationForm({
  schema,
  busy,
  onSubmit,
  onDecline,
}: {
  schema: unknown;
  busy: boolean;
  onSubmit: (content: Json) => void;
  onDecline: () => void;
}) {
  const fields = fieldsOf(schema);
  const [values, setValues] = useState<Record<string, Value | undefined>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, f.default])),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const put = (k: string, v: Value | undefined) => setValues((x) => ({ ...x, [k]: v }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = collect(fields, values);
    if (r.ok) onSubmit(r.content);
    else setErrors(r.errors);
  };

  return (
    <form className="elicit-form" onSubmit={submit} noValidate>
      {fields.map((f) => {
        const id = `el-${f.key}`;
        const v = values[f.key];
        const err = errors[f.key];
        const hint = f.description ? <span className="elicit-hint">{f.description}</span> : null;
        if (f.type === "boolean")
          return (
            <label key={f.key} className="elicit-check">
              <input type="checkbox" checked={v === true} onChange={(e) => put(f.key, e.target.checked)} />
              <span>
                {f.title}
                {hint}
              </span>
            </label>
          );
        if (f.type === "multi")
          return (
            <fieldset key={f.key} className="elicit-field">
              <legend>
                {f.title}
                {f.required && <span className="elicit-req"> *</span>}
              </legend>
              {hint}
              {f.options?.map((o) => {
                const list = Array.isArray(v) ? v : [];
                return (
                  <label key={o.value} className="elicit-check">
                    <input
                      type="checkbox"
                      checked={list.includes(o.value)}
                      onChange={(e) =>
                        put(f.key, e.target.checked ? [...list, o.value] : list.filter((x) => x !== o.value))
                      }
                    />
                    <span>{o.label}</span>
                  </label>
                );
              })}
              {err && <span className="elicit-err">{err}</span>}
            </fieldset>
          );
        return (
          <div key={f.key} className="elicit-field">
            <label htmlFor={id}>
              {f.title}
              {f.required && <span className="elicit-req"> *</span>}
            </label>
            {hint}
            {f.options ? (
              <select id={id} value={String(v ?? "")} onChange={(e) => put(f.key, e.target.value || undefined)}>
                <option value="">Choose…</option>
                {f.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id={id}
                type={f.type === "string" ? (INPUT_TYPE[f.format ?? ""] ?? "text") : "number"}
                step={f.type === "integer" ? 1 : "any"}
                min={f.type !== "string" ? f.min : undefined}
                max={f.type !== "string" ? f.max : undefined}
                value={v === undefined ? "" : String(v)}
                aria-invalid={!!err}
                onChange={(e) => put(f.key, e.target.value)}
              />
            )}
            {err && <span className="elicit-err">{err}</span>}
          </div>
        );
      })}
      <div className="control-actions">
        <button type="submit" className="primary" disabled={busy}>
          Submit
        </button>
        <button type="button" disabled={busy} onClick={onDecline}>
          Decline
        </button>
      </div>
    </form>
  );
}
