// A drafted message as an envelope: who it is to, the subject, and the ask in bold, with the body folded under it.
// `MessageBody` draws it inside a fixed-size visual node from core's `messageLayout`; `EnvelopeCard` draws the same
// envelope in flow on a send's permission card, with the full body and what changed since the previous draft.

import { draftDiff, type MessageStatus, type MessageVisual, messageLayout, type VisualRows } from "@argus/core";

export const STATUS_LABEL: Record<MessageStatus, string> = {
  draft: "Draft",
  "needs-approval": "Needs approval",
  sent: "Sent",
};
const CHANNEL_LABEL: Record<MessageVisual["channel"], string> = {
  email: "Email",
  slack: "Slack",
  sms: "SMS",
  linkedin: "LinkedIn",
  other: "Message",
};

export function messageTag(v: MessageVisual): string {
  return CHANNEL_LABEL[v.channel];
}

export function StatusPill({ status }: { status: MessageStatus }) {
  return <span className={`msg-status ${status}`}>{STATUS_LABEL[status]}</span>;
}

export function MessageBody({ v, rows }: { v: MessageVisual; rows: VisualRows }) {
  const L = messageLayout(v);
  return (
    <div className={`env ${v.status}`} style={{ top: rows.body.y, height: rows.body.h }}>
      {L.fields.map((f) => (
        <div key={f.label} className="env-field" style={{ top: f.y }} title={f.value}>
          <span className="env-label">{f.label}</span>
          <span className="env-value">{f.value}</span>
        </div>
      ))}
      <div className="env-ask" style={{ top: L.ask.y, height: L.ask.h }}>
        <span className="env-label">The ask</span>
        {L.ask.lines.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines are positional
          <b key={i}>{l}</b>
        ))}
        {v.deadline && <span className="env-deadline">By {v.deadline}</span>}
      </div>
      {L.body && (
        <div className="env-body" style={{ top: L.body.y }}>
          {L.body.lines.map((l, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines are positional
            <div key={i}>{l || " "}</div>
          ))}
        </div>
      )}
      {L.changed && (
        <div className="env-changed" style={{ top: L.changed.y }}>
          Revised since the last draft
        </div>
      )}
    </div>
  );
}

/** The envelope in flow, for a permission card: the ask first, then the full body with changes marked. */
export function EnvelopeCard({ m }: { m: MessageVisual }) {
  const diff = m.previous ? draftDiff(m.previous, m.body) : null;
  const changed = diff ? diff.filter((d) => d.op !== "same").length : 0;
  return (
    <div className="env-card" data-message={m.id}>
      <div className="env-card-head">
        <span className="vis-tag">{messageTag(m)}</span>
        <StatusPill status={m.status} />
      </div>
      <dl className="env-card-fields">
        <div>
          <dt>To</dt>
          <dd>{m.to.join(", ")}</dd>
        </div>
        {m.cc.length > 0 && (
          <div>
            <dt>Cc</dt>
            <dd>{m.cc.join(", ")}</dd>
          </div>
        )}
        {m.subject && (
          <div>
            <dt>Subject</dt>
            <dd>{m.subject}</dd>
          </div>
        )}
      </dl>
      <div className="env-card-ask">
        <span className="env-label">The ask</span>
        <b>{m.ask}</b>
        {m.deadline && <span className="env-deadline">By {m.deadline}</span>}
      </div>
      <details className="env-card-body" open={!!diff}>
        <summary>
          {diff ? `Message · ${changed} line${changed === 1 ? "" : "s"} changed since the last draft` : "Message"}
        </summary>
        {diff ? (
          <pre className="control-diff">
            {diff.map((d, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
              <span key={i} className={d.op === "same" ? "" : d.op}>
                {d.op === "add" ? "+ " : d.op === "del" ? "− " : "  "}
                {d.text}
                {"\n"}
              </span>
            ))}
          </pre>
        ) : (
          <pre className="env-card-text">{m.body}</pre>
        )}
      </details>
    </div>
  );
}
