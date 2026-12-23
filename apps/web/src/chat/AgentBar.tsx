// The agent selector at the top of the chat: who is in the session, what each is doing, and which one you are
// talking to (the canvas follows). The chevron opens the agent's card, where it can be edited and saved to the
// library; "+" adds an agent from the library or a blank one.

import type { AgentProfile, EffortName, PermissionModeName } from "@argus/core";
import { useEffect, useState } from "react";
import { type AgentFields, api, type ModelChoice } from "../engine/api.ts";
import { selectAgent } from "../engine/player.ts";
import { get, set, useApp } from "../engine/store.ts";
import { agentStatus, initials, isElsewhere, modesFor, type RosterMode, saveDraft, useRoster } from "./agents.ts";

const COLORS = ["#2f56e0", "#0b7a83", "#6e4bd8", "#c2410c", "#1e8556", "#b5761a", "#a31c9f", "#3b82f6"];
const EFFORTS: (EffortName | "")[] = ["", "low", "medium", "high", "xhigh", "max"];
const MODELS = ["", "opus", "sonnet", "haiku", "fable"];

/** Who an agent can run as, asked of the bridge once. */
let providerList: Promise<{ id: string; name: string }[]> | null = null;
function useProviders(): { id: string; name: string }[] {
  const [list, setList] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    providerList ??= api.providers();
    void providerList.then(setList);
  }, []);
  return list;
}

export function Avatar({ agent, size = 24 }: { agent: Pick<AgentProfile, "name" | "color">; size?: number }) {
  return (
    <span
      className="avatar"
      style={{ background: agent.color, width: size, height: size, fontSize: size * 0.42 }}
      aria-hidden="true"
    >
      {initials(agent.name)}
    </span>
  );
}

const STATUS_TEXT = {
  starting: "starting",
  running: "working",
  requires_action: "waiting for you",
  idle: "ready",
  closed: "ended",
} as const;

export function AgentBar() {
  const { mode, agents, sessionId } = useRoster();
  const selected = useApp((s) => s.agent);
  const expanded = useApp((s) => s.expandedAgent);
  const bridge = useApp((s) => s.bridge);
  const [adding, setAdding] = useState(false);
  const canEdit = mode !== "recorded";
  const showBar = agents.length > 1 || canEdit;
  if (!showBar) return null;

  const pick = (id: string) => {
    if (mode === "draft") set({ agent: id });
    else selectAgent(id);
  };
  const open = agents.find((a) => a.id === expanded);

  return (
    <div className="agentbar">
      <div className="agentbar-row" role="tablist" aria-label="Agents">
        {agents.map((a) => {
          const { status, waiting } = mode === "draft" ? { status: null, waiting: 0 } : agentStatus(a.id);
          const on = a.id === selected;
          return (
            <div key={a.id} className={`agent-chip${on ? " on" : ""}`}>
              <button
                type="button"
                role="tab"
                aria-selected={on}
                className="agent-pick"
                onClick={() => pick(a.id)}
                title={`${a.name}${a.role ? ` · ${a.role}` : ""}${status ? ` · ${STATUS_TEXT[status]}` : ""}`}
              >
                <span className="avatar-wrap">
                  <Avatar agent={a} />
                  {status && <i className={`presence ${status}`} />}
                </span>
                <span className="agent-name">{a.name}</span>
                {waiting > 0 && <span className="agent-badge">{waiting}</span>}
              </button>
              <button
                type="button"
                className="agent-expand"
                aria-label={`${expanded === a.id ? "Close" : "Open"} ${a.name}'s card`}
                aria-expanded={expanded === a.id}
                onClick={() => set({ expandedAgent: expanded === a.id ? null : a.id })}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <path
                    d="M2 3.5 5 6.5 8 3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          );
        })}
        {canEdit && bridge && agents.length < 8 && (
          <button
            type="button"
            className="agent-add"
            aria-label="Add an agent"
            title="Add an agent"
            onClick={() => setAdding((v) => !v)}
          >
            +
          </button>
        )}
      </div>
      {adding && <AddAgent mode={mode} sessionId={sessionId} agents={agents} onDone={() => setAdding(false)} />}
      {open && <AgentCard key={open.id} agent={open} mode={mode} sessionId={sessionId} agents={agents} />}
    </div>
  );
}

function AddAgent({
  mode,
  sessionId,
  agents,
  onDone,
}: {
  mode: RosterMode;
  sessionId: string | null;
  agents: AgentProfile[];
  onDone: () => void;
}) {
  const [library, setLibrary] = useState<AgentProfile[] | null>(null);
  useEffect(() => {
    void api.library().then(setLibrary);
  }, []);
  const taken = new Set(agents.map((a) => a.libraryId ?? a.id));
  const add = async (from: AgentProfile | null) => {
    const blank: AgentFields = {
      name: "New agent",
      role: "",
      instructions: "",
      color: COLORS[agents.length % COLORS.length] as string,
    };
    try {
      if (mode === "live" && sessionId) {
        const added = await api.addAgent(sessionId, from ? { libraryId: from.id } : { profile: blank });
        set({ expandedAgent: from ? null : added.id });
      } else {
        const ids = new Set(agents.map((a) => a.id));
        const base = from ? { ...from, libraryId: from.id } : { ...blank };
        let id = from?.id ?? "agent";
        for (let n = 2; ids.has(id); n++) id = `${from?.id ?? "agent"}-${n}`;
        saveDraft([...get().draft, { ...base, id }]);
        set({ agent: id, expandedAgent: from ? null : id });
      }
    } catch (err) {
      set({ notice: `Could not add that agent: ${(err as Error).message}` });
    }
    onDone();
  };
  return (
    <div className="agent-add-menu" role="menu">
      {library === null && <p className="note">Loading the library…</p>}
      {library?.map((a) => (
        <button key={a.id} type="button" role="menuitem" disabled={taken.has(a.id)} onClick={() => void add(a)}>
          <Avatar agent={a} size={20} />
          <span>
            <b>{a.name}</b>
            {a.role && <span className="muted"> · {a.role}</span>}
          </span>
        </button>
      ))}
      <button type="button" role="menuitem" onClick={() => void add(null)}>
        <span className="avatar blank">+</span>
        <span>
          <b>Blank agent</b>
          <span className="muted"> · define it yourself</span>
        </span>
      </button>
    </div>
  );
}

function AgentCard({
  agent,
  mode,
  sessionId,
  agents,
}: {
  agent: AgentProfile;
  mode: RosterMode;
  sessionId: string | null;
  agents: AgentProfile[];
}) {
  const [form, setForm] = useState<AgentProfile>(agent);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const readOnly = mode === "recorded";
  const providers = useProviders();
  /** an agent on another provider: its models are its own, and are known once it has started */
  const elsewhere = isElsewhere(form);
  const [own, setOwn] = useState<ModelChoice[]>([]);
  const asks = elsewhere && mode === "live" && form.provider === agent.provider ? sessionId : null;
  useEffect(() => {
    if (!asks) return setOwn([]);
    let alive = true;
    void api.models(asks, agent.id).then((list) => alive && setOwn(list));
    return () => {
      alive = false;
    };
  }, [asks, agent.id]);
  const modelChoices = elsewhere
    ? own.map((m) => ({ value: m.value, label: m.displayName }))
    : MODELS.filter(Boolean).map((m) => ({ value: m, label: `${m[0]?.toUpperCase()}${m.slice(1)}` }));
  const dirty = JSON.stringify(form) !== JSON.stringify(agent);
  const field = <K extends keyof AgentProfile>(k: K, v: AgentProfile[K]) => setForm((f) => ({ ...f, [k]: v }));
  const fields = (): AgentFields => {
    const { id: _id, libraryId: _lib, ...rest } = form;
    return {
      ...rest,
      model: rest.model || undefined,
      permissionMode: rest.permissionMode || undefined,
      effort: rest.effort || undefined,
      // 0 clears a budget (JSON can't send undefined)
      budgetUsd: rest.budgetUsd ?? 0,
    };
  };

  const run = async (what: () => Promise<void>) => {
    setBusy(true);
    setNote(null);
    try {
      await what();
    } catch (err) {
      setNote((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      if (mode === "live" && sessionId) {
        const r = await api.updateAgent(sessionId, agent.id, fields());
        setNote(
          r.restartNeeded
            ? "Saved. Name, role, instructions and effort take effect when this agent starts in a new session."
            : "Saved.",
        );
      } else {
        saveDraft(get().draft.map((a) => (a.id === agent.id ? form : a)));
        setNote("Saved for the next session.");
      }
    });
  const toLibrary = () =>
    run(async () => {
      if (mode === "live" && sessionId) {
        if (dirty) await api.updateAgent(sessionId, agent.id, fields());
        await api.saveAgent(sessionId, agent.id);
      } else {
        const saved = form.libraryId
          ? await api.libraryUpdate(form.libraryId, fields())
          : await api.libraryCreate(fields());
        const next = { ...form, libraryId: saved.id };
        setForm(next);
        saveDraft(get().draft.map((a) => (a.id === agent.id ? next : a)));
      }
      setNote("Saved to your library.");
    });
  const remove = () =>
    run(async () => {
      if (mode === "live" && sessionId) await api.removeAgent(sessionId, agent.id);
      else saveDraft(get().draft.filter((a) => a.id !== agent.id));
      set({ expandedAgent: null, agent: agents.find((a) => a.id !== agent.id)?.id ?? get().agent });
    });

  return (
    <div className="agent-card" style={{ borderTopColor: form.color }}>
      <div className="agent-card-head">
        <Avatar agent={form} size={32} />
        <div>
          <b>{form.name}</b>
          <div className="muted">{form.libraryId ? "From your library" : "Only in this session"}</div>
        </div>
      </div>
      {readOnly ? (
        <dl className="agent-facts">
          <div>
            <dt>Role</dt>
            <dd>{agent.role || "—"}</dd>
          </div>
          <div>
            <dt>Instructions</dt>
            <dd className="pre">{agent.instructions || "—"}</dd>
          </div>
          <div>
            <dt>Model</dt>
            <dd>{agent.model || "default"}</dd>
          </div>
          {agent.provider && agent.provider !== "claude" && (
            <div>
              <dt>Runs on</dt>
              <dd>{providers.find((p) => p.id === agent.provider)?.name ?? agent.provider}</dd>
            </div>
          )}
        </dl>
      ) : (
        <form
          className="agent-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label>
            Name
            <input value={form.name} maxLength={40} onChange={(e) => field("name", e.target.value)} />
          </label>
          <label>
            Role
            <input
              value={form.role}
              maxLength={120}
              placeholder="One line: what this agent is for"
              onChange={(e) => field("role", e.target.value)}
            />
          </label>
          <label>
            Instructions
            <textarea
              rows={4}
              value={form.instructions}
              maxLength={8000}
              placeholder="How it should work: sources to prefer, what to check, how to report"
              onChange={(e) => field("instructions", e.target.value)}
            />
          </label>
          <div className="agent-form-row">
            {(providers.length > 1 || elsewhere) && (
              <label title="Which agent does the work. Others than Claude run their own program over the Agent Client Protocol, with their own tools and models; it takes effect when the agent next starts.">
                Runs on
                <select
                  value={form.provider ?? "claude"}
                  onChange={(e) => {
                    const provider = e.target.value === "claude" ? undefined : e.target.value;
                    // a model belongs to its provider, and effort to Claude
                    setForm((f) => ({ ...f, provider, model: undefined, ...(provider ? { effort: undefined } : {}) }));
                  }}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  {elsewhere && !providers.some((p) => p.id === form.provider) && (
                    <option value={form.provider}>{form.provider}</option>
                  )}
                </select>
              </label>
            )}
            <label>
              Model
              <select
                value={form.model ?? ""}
                title={elsewhere && !own.length ? "Its models are listed once it has started in a session" : undefined}
                onChange={(e) => field("model", e.target.value || undefined)}
              >
                <option value="">Default</option>
                {modelChoices.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
                {form.model && !modelChoices.some((m) => m.value === form.model) && (
                  <option value={form.model}>{form.model}</option>
                )}
              </select>
            </label>
            <label>
              Asks before
              <select
                value={form.permissionMode ?? ""}
                onChange={(e) =>
                  field("permissionMode", (e.target.value || undefined) as PermissionModeName | undefined)
                }
              >
                <option value="">Session default</option>
                {modesFor(form).map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Effort
              <select
                value={form.effort ?? ""}
                disabled={elsewhere}
                onChange={(e) => field("effort", (e.target.value || undefined) as EffortName | undefined)}
              >
                {EFFORTS.map((x) => (
                  <option key={x} value={x}>
                    {x || "Default"}
                  </option>
                ))}
              </select>
            </label>
            <label title="Once it has spent this much, it takes no new turns until you raise it. Checked when a turn ends.">
              Budget (USD)
              <input
                type="number"
                min={0}
                step={0.5}
                placeholder="None"
                value={form.budgetUsd ? form.budgetUsd : ""}
                onChange={(e) => field("budgetUsd", e.target.value ? Math.max(0, Number(e.target.value)) : undefined)}
              />
            </label>
          </div>
          <div className="agent-colors" role="radiogroup" aria-label="Color">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={form.color === c ? "on" : ""}
                style={{ background: c }}
                aria-label={`Color ${c}`}
                aria-pressed={form.color === c}
                onClick={() => field("color", c)}
              />
            ))}
          </div>
          <div className="control-actions">
            <button type="submit" className="primary" disabled={busy || !dirty || !form.name.trim()}>
              {mode === "live" ? "Save" : "Save for next session"}
            </button>
            <button type="button" disabled={busy || !form.name.trim()} onClick={() => void toLibrary()}>
              {form.libraryId ? "Update in library" : "Save to library"}
            </button>
            {agents.length > 1 && (
              <button type="button" className="linkbtn danger" disabled={busy} onClick={() => void remove()}>
                Remove
              </button>
            )}
          </div>
          {note && <p className="note">{note}</p>}
        </form>
      )}
    </div>
  );
}
