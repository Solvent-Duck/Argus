// Requests the agent is blocked on: permission prompts, questions, plan approval, MCP elicitations.
// Each kind has its own card. While pending in a live session the card is interactive; afterwards it keeps
// a one-line record of what was decided.

import {
  basename,
  type Control,
  type ControlResponse,
  DEFAULT_AGENT,
  domainOf,
  draftDiff,
  PRESET_IDS,
  parsePresets,
  parseToolkit,
  type Question,
  SAVE_PRESETS_TOOL,
  SAVE_TOOLKIT_TOOL,
  sendBody,
  sendDiffers,
  splitMcpName,
} from "@argus/core";
import { useState } from "react";
import { Glyph, toolkitGlyph } from "../canvas/glyphs.tsx";
import { api } from "../engine/api.ts";
import { agentView } from "../engine/player.ts";
import { set, useApp } from "../engine/store.ts";
import { EnvelopeCard } from "../objects/Envelope.tsx";
import { agentName } from "./agents.ts";
import { ElicitationForm } from "./ElicitationForm.tsx";
import { Markdown } from "./markdown.tsx";

const str = (v: unknown) => (typeof v === "string" ? v : "");
/** The agent a control belongs to, by its id prefix (`analyst.c3`). Only the session on this page has its names here. */
const who = (c: Control, elsewhere: boolean) => {
  const id = c.id.includes(".") ? (c.id.split(".")[0] ?? "") : DEFAULT_AGENT;
  return !elsewhere ? agentName(id) : id === DEFAULT_AGENT ? "The agent" : id;
};
const clipLines = (s: string, n: number) => {
  const lines = s.split("\n");
  return lines.length > n ? `${lines.slice(0, n).join("\n")}\n… ${lines.length - n} more lines` : s;
};

function outcome(c: Control): string {
  if (c.status === "cancelled") return "Withdrawn";
  const r = c.response;
  if (!r) return "";
  switch (r.kind) {
    case "permission":
      return r.behavior === "allow"
        ? r.always
          ? "Always allowed"
          : "Allowed"
        : r.interrupt
          ? "Denied and stopped"
          : "Denied";
    case "question":
      return "answers" in r ? `Answered: ${Object.values(r.answers).join(" · ")}` : "Skipped";
    case "plan":
      return r.approve
        ? r.mode === "acceptEdits"
          ? "Approved, edits auto-accepted"
          : "Plan approved"
        : "Sent back for changes";
    case "elicitation":
      return r.action === "accept" ? "Provided" : r.action === "decline" ? "Declined" : "Cancelled";
    case "dialog":
      return r.behavior === "completed" ? "Done" : "Cancelled";
  }
}

/** Where an MCP server's definition came from, in words. Trust follows the source, never the name. */
function trustLabel(source: string): string {
  switch (source) {
    case "sdk":
      return "built into Argus";
    case "claudeai":
      return "claude.ai connector";
    case "plugin":
      return "from a plugin";
    case "user":
      return "your Claude Code settings";
    case "project":
    case "local":
      return "this project's settings";
    default:
      return source ? `configured (${source})` : "configured";
  }
}

/** `of` is the session it belongs to, when that is not the one this page has open. */
export function ControlCard({ control: c, of }: { control: Control; of?: { id: string; live: boolean } }) {
  const session = useApp((s) => s.session);
  const mode = useApp((s) => s.mode);
  const [busy, setBusy] = useState(false);
  const to = of ?? (mode === "live" && session && session.status !== "closed" ? { id: session.id, live: true } : null);
  const live = !!to?.live && c.status === "pending";

  const answer = async (response: ControlResponse) => {
    if (!to) return;
    setBusy(true);
    try {
      await api.respond(to.id, c.id, response);
    } catch (err) {
      set({ notice: `Could not send that answer: ${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
  };
  const props = { c, live, busy, answer, elsewhere: !!of };

  return (
    <div className={`control ${c.kind} ${c.status}`} data-control={c.id}>
      {c.kind === "permission" && <PermissionCard {...props} />}
      {c.kind === "question" && <QuestionCard {...props} />}
      {c.kind === "plan" && <PlanCard {...props} />}
      {c.kind === "elicitation" && <ElicitationCard {...props} />}
      {!live && !of && (
        <div className="control-outcome">{c.status === "pending" ? "Waiting for an answer" : outcome(c)}</div>
      )}
    </div>
  );
}

interface CardProps {
  c: Control;
  live: boolean;
  busy: boolean;
  answer: (r: ControlResponse) => void;
  elsewhere: boolean;
}

function Head({ kind, title, badge }: { kind: string; title: string; badge?: string }) {
  return (
    <div className="control-head">
      <span className="control-kind">{kind}</span>
      <span className="control-title">{title}</span>
      {badge && <span className="control-badge">{badge}</span>}
    </div>
  );
}

// ---------- permission ----------

function describePermission(
  tool: string,
  input: Record<string, unknown>,
  pending = true,
): { title: string; preview: React.ReactNode } {
  if (tool === SAVE_PRESETS_TOOL)
    return {
      title: "Save the team's task presets",
      preview: <PresetReview presets={input.presets} replace={!!input.replace} compare={pending} />,
    };
  if (tool === SAVE_TOOLKIT_TOOL)
    return {
      title: "Save how the canvas draws these tools",
      preview: <ToolkitDiff entries={input.entries} replace={!!input.replace} compare={pending} />,
    };
  const mcp = splitMcpName(tool);
  if (mcp)
    return {
      title: `Use ${mcp.tool.replace(/[_-]+/g, " ")} on ${mcp.server.replace(/^claude[._ ]?ai[._ ]/i, "")}`,
      preview: <KeyValues input={input} />,
    };
  switch (tool) {
    case "Bash":
      return {
        title: str(input.description) || "Run a command",
        preview: <pre className="control-code">$ {str(input.command)}</pre>,
      };
    case "Write":
      return {
        title: `Write ${basename(input.file_path)}`,
        preview: (
          <>
            <div className="control-path">{str(input.file_path)}</div>
            <pre className="control-code">{clipLines(str(input.content), 16)}</pre>
          </>
        ),
      };
    case "Edit":
    case "MultiEdit": {
      const edits =
        tool === "MultiEdit" && Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [input];
      return {
        title: `Edit ${basename(input.file_path)}`,
        preview: (
          <>
            <div className="control-path">{str(input.file_path)}</div>
            {edits.slice(0, 3).map((e, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: edits are positional
              <pre key={i} className="control-diff">
                {clipLines(str(e.old_string), 10)
                  .split("\n")
                  .map((l, j) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
                    <span key={`o${j}`} className="del">
                      − {l}
                      {"\n"}
                    </span>
                  ))}
                {clipLines(str(e.new_string), 10)
                  .split("\n")
                  .map((l, j) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
                    <span key={`n${j}`} className="add">
                      + {l}
                      {"\n"}
                    </span>
                  ))}
              </pre>
            ))}
          </>
        ),
      };
    }
    case "WebFetch":
      return {
        title: `Open ${domainOf(str(input.url))}`,
        preview: <div className="control-path">{str(input.url)}</div>,
      };
    case "Skill":
      return { title: `Run the ${str(input.skill)} skill`, preview: null };
    case "Agent":
    case "Task":
      return {
        title: `Start a sub-agent: ${str(input.description)}`,
        preview: <Markdown text={clipLines(str(input.prompt), 12)} className="control-md" />,
      };
    default:
      return { title: `Use ${tool}`, preview: <KeyValues input={input} /> };
  }
}

/**
 * A send of a message the agent presented: the envelope it drafted instead of the raw input, so the approver reads
 * the ask, the recipients and what changed since the previous draft. If the call would send other words than the
 * draft, the card says so and shows the difference; the raw input is always one click away.
 */
function describeSend(
  tool: string,
  input: Record<string, unknown>,
  m: NonNullable<Control["envelope"]>["message"],
): { title: string; preview: React.ReactNode } {
  const mcp = splitMcpName(tool);
  const differs = sendDiffers(input, m);
  return {
    title: `Send ${m.subject ? `“${m.subject}”` : "a message"} to ${m.to.join(", ")}${mcp ? ` with ${mcp.server.replace(/^claude[._ ]?ai[._ ]/i, "")}` : ""}`,
    preview: (
      <>
        <EnvelopeCard m={m} />
        {differs && (
          <div className="control-note env-mismatch">
            The text being sent differs from this draft:
            <EnvelopeDiff before={m.body} after={sendBody(input) ?? ""} />
          </div>
        )}
        <details className="control-note-box">
          <summary>Tool input</summary>
          <KeyValues input={input} />
        </details>
      </>
    ),
  };
}

function EnvelopeDiff({ before, after }: { before: string; after: string }) {
  return (
    <pre className="control-diff">
      {draftDiff(before, after)
        .filter((d) => d.op !== "same")
        .map((d, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
          <span key={i} className={d.op}>
            {d.op === "add" ? "+ " : "− "}
            {d.text}
            {"\n"}
          </span>
        ))}
    </pre>
  );
}

/**
 * The entries `/setup` wants to save, each marked new, changed or unchanged against the toolkit in force. Once
 * answered, the toolkit in force may already include them, so the entries are listed without the comparison.
 */
function ToolkitDiff({ entries, replace, compare }: { entries: unknown; replace: boolean; compare: boolean }) {
  const current = agentView().state.toolkit;
  const list = Array.isArray(entries) ? (entries as Record<string, unknown>[]) : [];
  const parsed = parseToolkit(list);
  const byMatch = new Map(current.map((e) => [e.match, JSON.stringify(e)]));
  const dropped = replace && compare ? current.filter((e) => !list.some((x) => x.match === e.match)) : [];
  return (
    <div className="toolkit-diff">
      {!parsed.ok && (
        <p className="control-note">
          Some entries are invalid and will be rejected:{"\n"}
          {parsed.error}
        </p>
      )}
      <ul>
        {list.slice(0, 40).map((e, i) => {
          const match = str(e.match);
          const before = byMatch.get(match);
          const state = !compare ? "listed" : !before ? "new" : before === JSON.stringify(e) ? "same" : "changed";
          const glyph = toolkitGlyph(str(e.icon));
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: entries are positional and may repeat a match
            <li key={i} className={`tk-${state}`}>
              <span className="tk-state">
                {state === "new" ? "+" : state === "changed" ? "~" : state === "same" ? "=" : "·"}
              </span>
              {glyph ? <Glyph name={glyph} /> : <span className="tk-noicon" />}
              <code title={match}>{match}</code>
              <span className="tk-kind">{str(e.kind)}</span>
              {str(e.label) && <span className="tk-label">{str(e.label)}</span>}
            </li>
          );
        })}
        {dropped.map((e) => (
          <li key={`x${e.match}`} className="tk-removed">
            <span className="tk-state">−</span>
            <span className="tk-noicon" />
            <code>{e.match}</code>
            <span className="tk-kind">removed</span>
          </li>
        ))}
      </ul>
      {list.length > 40 && <p className="control-note">…and {list.length - 40} more</p>}
    </div>
  );
}

/** Each preset as its title, when to use it, its steps and its panels (the lead first), marked new, changed or kept. */
function PresetReview({ presets, replace, compare }: { presets: unknown; replace: boolean; compare: boolean }) {
  const team = agentView().state.presets;
  const list = Array.isArray(presets) ? (presets as Record<string, unknown>[]) : [];
  const parsed = parsePresets(list);
  const before = new Map(team.map((p) => [p.id, JSON.stringify(p)]));
  const dropped = replace && compare ? team.filter((p) => !list.some((x) => x.id === p.id)) : [];
  return (
    <div className="toolkit-diff preset-review">
      {!parsed.ok && (
        <p className="control-note">
          Some presets are invalid and will be rejected:{"\n"}
          {parsed.error}
        </p>
      )}
      <ul>
        {list.slice(0, 20).map((p, i) => {
          const id = str(p.id);
          const prev = before.get(id);
          const state = !compare ? "listed" : !prev ? "new" : prev === JSON.stringify(p) ? "same" : "changed";
          const panels = (Array.isArray(p.panels) ? p.panels : []) as Record<string, unknown>[];
          const outline = (Array.isArray(p.outline) ? p.outline : []).map(str);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: presets are positional and may repeat an id
            <li key={i} className={`tk-${state}`}>
              <span className="tk-state">
                {state === "new" ? "+" : state === "changed" ? "~" : state === "same" ? "=" : "·"}
              </span>
              <div className="preset-body">
                <div>
                  <strong>{str(p.title)}</strong> <code>{id}</code>
                  {PRESET_IDS.includes(id) && <span className="tk-kind">replaces the built-in</span>}
                  {p.verdict === true && <span className="tk-kind">verdict</span>}
                </div>
                {str(p.use) && <div className="preset-use">{str(p.use)}</div>}
                {outline.length > 0 && <div className="preset-line">Steps: {outline.join(" → ")}</div>}
                {panels.length > 0 && (
                  <div className="preset-line">
                    Shows:{" "}
                    {panels
                      .map((x) => `${str(x.name)}${x.lead ? " (lead)" : ""}${x.mark ? ` · ${str(x.mark)}` : ""}`)
                      .join(", ")}
                  </div>
                )}
              </div>
            </li>
          );
        })}
        {dropped.map((p) => (
          <li key={`x${p.id}`} className="tk-removed">
            <span className="tk-state">−</span>
            <code>{p.id}</code>
            <span className="tk-kind">removed</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function KeyValues({ input }: { input: Record<string, unknown> }) {
  const rows = Object.entries(input).slice(0, 8);
  if (!rows.length) return null;
  return (
    <dl className="control-kv">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{typeof v === "string" ? clipLines(v, 6) : JSON.stringify(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

function PermissionCard({ c, live, busy, answer, elsewhere }: CardProps) {
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState("");
  const { title, preview } = c.envelope
    ? describeSend(c.tool, c.input, c.envelope.message)
    : // what it would change is known only for the session on this page
      describePermission(c.tool, c.input, c.status === "pending" && !elsewhere);
  const server = c.meta.mcpServer as { name?: string; source?: string } | undefined;
  const why = str(c.meta.decisionReason);
  const blocked = str(c.meta.blockedPath);
  const defaultNo = !!c.meta.defaultToNo;
  return (
    <>
      <Head kind="Permission" title={title} badge={server ? trustLabel(str(server.source)) : undefined} />
      {preview}
      {blocked && <p className="control-note">Outside the work folder: {blocked}</p>}
      {why && <p className="control-note">Why it's asking: {why}</p>}
      {live && !denying && (
        <div className="control-actions">
          <button
            type="button"
            className={defaultNo ? "" : "primary"}
            disabled={busy}
            onClick={() => answer({ kind: "permission", behavior: "allow" })}
          >
            Allow
          </button>
          {c.meta.canAlwaysAllow ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => answer({ kind: "permission", behavior: "allow", always: true })}
              title="Don't ask again for this in this session"
            >
              Always allow
            </button>
          ) : null}
          <button type="button" className={defaultNo ? "primary" : ""} disabled={busy} onClick={() => setDenying(true)}>
            Deny…
          </button>
        </div>
      )}
      {live && denying && (
        <div className="control-deny">
          <input
            type="text"
            placeholder="Tell Claude why, or what to do instead (optional)"
            aria-label="Reason for denying"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="control-actions">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => answer({ kind: "permission", behavior: "deny", message: reason.trim() || undefined })}
            >
              Deny
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                answer({ kind: "permission", behavior: "deny", message: reason.trim() || undefined, interrupt: true })
              }
            >
              Deny and stop
            </button>
            <button type="button" className="linkbtn" onClick={() => setDenying(false)}>
              Back
            </button>
          </div>
        </div>
      )}
    </>
  );
}

// ---------- question ----------

function QuestionCard({ c, live, busy, answer, elsewhere }: CardProps) {
  const questions = (Array.isArray(c.input.questions) ? c.input.questions : []) as Question[];
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [focus, setFocus] = useState<Record<string, string>>({});
  const toggle = (q: Question, label: string) => {
    setFocus((f) => ({ ...f, [q.question]: label }));
    setPicked((p) => {
      const cur = p[q.question] ?? [];
      const next = q.multiSelect ? (cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label]) : [label];
      return { ...p, [q.question]: next };
    });
  };
  const answers = Object.fromEntries(
    questions.map((q) => {
      const typed = other[q.question]?.trim();
      return [q.question, [...(picked[q.question] ?? []), ...(typed ? [typed] : [])].join(", ")];
    }),
  );
  const annotations = Object.fromEntries(
    Object.entries(notes)
      .filter(([, v]) => v.trim())
      .map(([k, v]) => [k, { notes: v.trim() }]),
  );
  const complete = questions.every((q) => answers[q.question]);
  const given = c.response?.kind === "question" && "answers" in c.response ? c.response.answers : null;

  return (
    <>
      <Head
        kind="Question"
        title={
          questions.length > 1
            ? `${questions.length} questions from ${who(c, elsewhere)}`
            : `${who(c, elsewhere)} has a question`
        }
      />
      {questions.map((q, qi) => {
        const preview = q.options.find((o) => o.label === focus[q.question])?.preview;
        return (
          <fieldset key={q.question} className="control-q">
            <legend>
              {q.header && <span className="chip">{q.header}</span>} {questions.length > 1 && `${qi + 1}. `}
              {q.question}
            </legend>
            {live ? (
              <>
                <div className="control-options">
                  {q.options.map((o) => {
                    const on = (picked[q.question] ?? []).includes(o.label);
                    return (
                      <button
                        key={o.label}
                        type="button"
                        className={`${on ? "on" : ""}${q.multiSelect ? " multi" : ""}`}
                        aria-pressed={on}
                        disabled={busy}
                        onClick={() => toggle(q, o.label)}
                        onFocus={() => setFocus((f) => ({ ...f, [q.question]: o.label }))}
                        onMouseEnter={() => o.preview && setFocus((f) => ({ ...f, [q.question]: o.label }))}
                      >
                        <b>{o.label}</b>
                        {o.description && <span>{o.description}</span>}
                      </button>
                    );
                  })}
                </div>
                {preview && <pre className="control-preview">{preview}</pre>}
                <input
                  type="text"
                  placeholder={q.multiSelect ? "Something else (added to your picks)" : "Something else…"}
                  aria-label={`Other answer to: ${q.question}`}
                  value={other[q.question] ?? ""}
                  onChange={(e) => {
                    const v = e.target.value;
                    setOther((o) => ({ ...o, [q.question]: v }));
                    if (v && !q.multiSelect) setPicked((p) => ({ ...p, [q.question]: [] }));
                  }}
                />
                <details className="control-note-box">
                  <summary>Add a note</summary>
                  <textarea
                    rows={2}
                    aria-label={`Note for: ${q.question}`}
                    value={notes[q.question] ?? ""}
                    onChange={(e) => setNotes((n) => ({ ...n, [q.question]: e.target.value }))}
                  />
                </details>
              </>
            ) : (
              given && <div className="control-given">{given[q.question] || "No answer"}</div>
            )}
          </fieldset>
        );
      })}
      {live && (
        <div className="control-actions">
          <button
            type="button"
            className="primary"
            disabled={busy || !complete}
            onClick={() =>
              answer({ kind: "question", answers, ...(Object.keys(annotations).length ? { annotations } : {}) })
            }
          >
            Answer
          </button>
          <button type="button" disabled={busy} onClick={() => answer({ kind: "question", dismissed: true })}>
            Skip
          </button>
        </div>
      )}
    </>
  );
}

// ---------- plan ----------

function PlanCard({ c, live, busy, answer, elsewhere }: CardProps) {
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState("");
  const plan = str(c.input.plan);
  return (
    <>
      <Head kind="Plan" title={`${who(c, elsewhere)}'s plan, for your approval`} />
      <Markdown text={plan} className="control-md control-plan" />
      {live && !revising && (
        <div className="control-actions">
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => answer({ kind: "plan", approve: true, mode: "default" })}
          >
            Approve
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => answer({ kind: "plan", approve: true, mode: "acceptEdits" })}
            title="Approve, and let file edits go ahead without asking"
          >
            Approve, auto-accept edits
          </button>
          <button type="button" disabled={busy} onClick={() => setRevising(true)}>
            Keep planning…
          </button>
        </div>
      )}
      {live && revising && (
        <div className="control-deny">
          <textarea
            rows={3}
            placeholder="What should change?"
            aria-label="Plan feedback"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
          />
          <div className="control-actions">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => answer({ kind: "plan", approve: false, feedback: feedback.trim() || undefined })}
            >
              Send back
            </button>
            <button type="button" className="linkbtn" onClick={() => setRevising(false)}>
              Back
            </button>
          </div>
        </div>
      )}
    </>
  );
}

// ---------- MCP elicitation ----------

/**
 * Form mode renders the server's schema as a form. URL mode shows where the server wants to send you (often a
 * sign-in page): opening it accepts, and the server reports back with `elicitation_complete` when you are done.
 */
function ElicitationCard({ c, live, busy, answer }: CardProps) {
  const server = str(c.meta.serverName) || "An MCP server";
  const urlMode = c.meta.mode === "url";
  const url = typeof c.meta.url === "string" && /^https?:\/\//.test(c.meta.url) ? c.meta.url : null;
  const r = c.response?.kind === "elicitation" ? c.response : null;
  const decline = () => answer({ kind: "elicitation", action: "decline" });
  return (
    <>
      <Head
        kind={urlMode ? "Sign-in or link" : "Input requested"}
        title={str(c.meta.title) || `${server} ${urlMode ? "wants you to open a link" : "needs input"}`}
        badge={server}
      />
      {c.meta.message ? <p className="control-note">{String(c.meta.message)}</p> : null}
      {urlMode && url && <div className="control-path">{url}</div>}
      {live && urlMode && (
        <div className="control-actions">
          {url && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => {
                window.open(url, "_blank", "noopener,noreferrer");
                answer({ kind: "elicitation", action: "accept" });
              }}
            >
              Open {new URL(url).hostname}
            </button>
          )}
          <button type="button" disabled={busy} onClick={decline}>
            Decline
          </button>
        </div>
      )}
      {live && !urlMode && (
        <ElicitationForm
          schema={c.meta.requestedSchema}
          busy={busy}
          onSubmit={(content) => answer({ kind: "elicitation", action: "accept", content })}
          onDecline={decline}
        />
      )}
      {!live && r?.action === "accept" && r.content && Object.keys(r.content).length > 0 && (
        <KeyValues input={r.content} />
      )}
      {!live && urlMode && r?.action === "accept" && (
        <p className="control-note">{c.meta.completed ? `${server} confirmed it's done.` : `Waiting for ${server}.`}</p>
      )}
    </>
  );
}
