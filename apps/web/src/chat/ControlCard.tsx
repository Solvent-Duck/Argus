// A request the agent is blocked on: permission prompt, question, plan approval, MCP elicitation.
// Deliberately plain for now; P3 gives each kind its own designed card and a gate on the canvas.

import type { Control, ControlResponse, Question } from "@argus/core";
import { useState } from "react";
import { api } from "../engine/api.ts";
import { set, useApp } from "../engine/store.ts";

const KIND_LABEL = {
  permission: "Permission",
  question: "Question",
  plan: "Plan",
  elicitation: "Input requested",
  dialog: "Dialog",
};

function summarizeInput(input: Record<string, unknown>): string {
  const s = JSON.stringify(input, null, 2);
  return s.length > 600 ? `${s.slice(0, 599)}…` : s;
}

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
      return "answers" in r ? `Answered: ${Object.values(r.answers).join(" · ")}` : "Dismissed";
    case "plan":
      return r.approve ? "Plan approved" : "Sent back for changes";
    case "elicitation":
      return r.action === "accept" ? "Provided" : r.action === "decline" ? "Declined" : "Cancelled";
    case "dialog":
      return r.behavior === "completed" ? "Done" : "Cancelled";
  }
}

export function ControlCard({ control: c }: { control: Control }) {
  const session = useApp((s) => s.session);
  const mode = useApp((s) => s.mode);
  const [busy, setBusy] = useState(false);
  const live = mode === "live" && !!session && session.status !== "closed" && c.status === "pending";

  const answer = async (response: ControlResponse) => {
    if (!session) return;
    setBusy(true);
    try {
      await api.respond(session.id, c.id, response);
    } catch (err) {
      set({ notice: `Could not send that answer: ${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  const title =
    c.kind === "permission"
      ? String(c.meta.title ?? `Claude wants to use ${c.tool}`)
      : c.kind === "elicitation"
        ? `${String(c.meta.serverName ?? "An MCP server")} needs input`
        : KIND_LABEL[c.kind];

  return (
    <div className={`control ${c.kind} ${c.status}`} data-control={c.id}>
      <div className="control-head">
        <span className="control-kind">{KIND_LABEL[c.kind]}</span>
        <span className="control-title">{title}</span>
      </div>
      {c.kind === "permission" && <PermissionBody c={c} live={live} busy={busy} answer={answer} />}
      {c.kind === "question" && <QuestionBody c={c} live={live} busy={busy} answer={answer} />}
      {c.kind === "plan" && <PlanBody c={c} live={live} busy={busy} answer={answer} />}
      {c.kind === "elicitation" && <ElicitationBody c={c} live={live} busy={busy} answer={answer} />}
      {!live && c.status !== "pending" && <div className="control-outcome">{outcome(c)}</div>}
      {!live && c.status === "pending" && <div className="control-outcome">Waiting for an answer</div>}
    </div>
  );
}

interface BodyProps {
  c: Control;
  live: boolean;
  busy: boolean;
  answer: (r: ControlResponse) => void;
}

function PermissionBody({ c, live, busy, answer }: BodyProps) {
  const reason = c.meta.decisionReason ?? c.meta.description;
  return (
    <>
      {reason ? <p className="control-note">{String(reason)}</p> : null}
      <pre className="control-input">{summarizeInput(c.input)}</pre>
      {live && (
        <div className="control-actions">
          <button
            type="button"
            className="primary"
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
            >
              Always allow
            </button>
          ) : null}
          <button type="button" disabled={busy} onClick={() => answer({ kind: "permission", behavior: "deny" })}>
            Deny
          </button>
        </div>
      )}
    </>
  );
}

function QuestionBody({ c, live, busy, answer }: BodyProps) {
  const questions = (Array.isArray(c.input.questions) ? c.input.questions : []) as Question[];
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const toggle = (q: Question, label: string) =>
    setPicked((p) => {
      const cur = p[q.question] ?? [];
      const next = q.multiSelect ? (cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label]) : [label];
      return { ...p, [q.question]: next };
    });
  const answers = Object.fromEntries(
    questions.map((q) => [
      q.question,
      [...(picked[q.question] ?? []), ...(other[q.question]?.trim() ? [other[q.question]?.trim()] : [])].join(", "),
    ]),
  );
  const complete = questions.every((q) => answers[q.question]);
  return (
    <>
      {questions.map((q) => (
        <fieldset key={q.question} className="control-q">
          <legend>
            {q.header && <span className="chip">{q.header}</span>} {q.question}
          </legend>
          <div className="control-options" hidden={!live}>
            {q.options.map((o) => (
              <button
                key={o.label}
                type="button"
                className={(picked[q.question] ?? []).includes(o.label) ? "on" : ""}
                aria-pressed={(picked[q.question] ?? []).includes(o.label)}
                disabled={!live || busy}
                onClick={() => toggle(q, o.label)}
                title={o.description}
              >
                <b>{o.label}</b>
                {o.description && <span>{o.description}</span>}
              </button>
            ))}
          </div>
          {live && (
            <input
              type="text"
              placeholder="Other…"
              aria-label={`Other answer to: ${q.question}`}
              value={other[q.question] ?? ""}
              onChange={(e) => setOther((o) => ({ ...o, [q.question]: e.target.value }))}
            />
          )}
        </fieldset>
      ))}
      {live && (
        <div className="control-actions">
          <button
            type="button"
            className="primary"
            disabled={busy || !complete}
            onClick={() => answer({ kind: "question", answers })}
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

function PlanBody({ c, live, busy, answer }: BodyProps) {
  const [feedback, setFeedback] = useState("");
  return (
    <>
      <pre className="control-plan">{String(c.input.plan ?? "")}</pre>
      {live && (
        <>
          <input
            type="text"
            placeholder="What should change? (optional)"
            aria-label="Plan feedback"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
          />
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
            >
              Approve, auto-accept edits
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => answer({ kind: "plan", approve: false, feedback: feedback.trim() || undefined })}
            >
              Keep planning
            </button>
          </div>
        </>
      )}
    </>
  );
}

function ElicitationBody({ c, live, busy, answer }: BodyProps) {
  const url = typeof c.meta.url === "string" && /^https?:\/\//.test(c.meta.url) ? c.meta.url : null;
  return (
    <>
      {c.meta.message ? <p className="control-note">{String(c.meta.message)}</p> : null}
      {url && (
        <a href={url} target="_blank" rel="noopener noreferrer" className="control-link">
          Open {new URL(url).hostname}
        </a>
      )}
      {live && (
        <div className="control-actions">
          {url && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => answer({ kind: "elicitation", action: "accept" })}
            >
              Done
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => answer({ kind: "elicitation", action: "decline" })}>
            Decline
          </button>
        </div>
      )}
    </>
  );
}
