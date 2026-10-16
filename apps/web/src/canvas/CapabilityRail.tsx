// The capability rail: what the selected agent can use, read-only. Model, permission mode and effort; MCP servers
// and claude.ai connectors with their status; skills, sub-agents and plugins; context size; and how many tools
// still use the default look, with a way to run /setup. Integrations are configured in Claude Code, not here.

import { uncoveredTools } from "@argus/core";
import { useEffect, useRef, useState } from "react";
import { agentStatus } from "../chat/agents.ts";
import { api } from "../engine/api.ts";
import { agentView } from "../engine/player.ts";
import { set, useApp } from "../engine/store.ts";
import { Glyph } from "./glyphs.tsx";

const STATUS_LABEL: Record<string, string> = {
  connected: "connected",
  pending: "connecting",
  "needs-auth": "needs sign-in",
  failed: "failed",
  disabled: "off",
};

/** Where a server's definition came from, in a few words. */
const SOURCE_LABEL: Record<string, string> = {
  sdk: "Argus",
  claudeai: "claude.ai connector",
  plugin: "plugin",
  user: "your settings",
  project: "project",
  local: "project",
};

const serverName = (n: string) => n.replace(/^claude[._ ]?ai[._ ]/i, "");
const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

export function CapabilityRail() {
  useApp((s) => s.rev);
  const agent = useApp((s) => s.agent);
  const session = useApp((s) => s.session);
  const mode = useApp((s) => s.mode);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  const S = agentView().state;
  const caps = S.capabilities;
  if (!caps) return null;
  // Argus's own server is an implementation detail
  const servers = caps.mcpServers.filter((s) => s.name !== "argus");
  const uncovered = uncoveredTools(caps, S.toolkit);
  const attention = servers.filter((s) => s.status === "failed" || s.status === "needs-auth").length;
  const skills = caps.skills.filter((s) => !s.startsWith("argus:"));
  // nothing to show: no servers, skills or untailored tools (a research run with only Argus's own tools)
  if (!servers.length && !skills.length && !uncovered.length) return null;
  const status = agentStatus(agent).status;
  const canSetup = mode === "live" && !!session && session.status !== "closed" && status === "idle";

  const runSetup = async () => {
    if (!session) return;
    setOpen(false);
    try {
      await api.send(session.id, "/setup", "next", [], agent);
    } catch (err) {
      set({ notice: `Could not start /setup: ${(err as Error).message}` });
    }
  };

  return (
    <div className="caprail" ref={ref}>
      <button
        type="button"
        className="chipbtn"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
        title="What this agent can use"
      >
        <Glyph name="integration" />
        <span className="caprail-sum">
          {servers.length} server{servers.length === 1 ? "" : "s"}
          {skills.length > 0 && ` · ${skills.length} skill${skills.length === 1 ? "" : "s"}`}
        </span>
        {attention > 0 && (
          <>
            <span className="caprail-dot warn" aria-hidden="true" />
            <span className="sr-only">{attention} need attention</span>
          </>
        )}
        {uncovered.length > 0 && (
          <span className="caprail-count" title={`${uncovered.length} tools use the default look`}>
            {uncovered.length}
          </span>
        )}
      </button>
      {open && (
        <div className="caprail-panel" role="dialog" aria-label="Capabilities">
          <dl className="caprail-facts">
            <div>
              <dt>Model</dt>
              <dd>{caps.model || "default"}</dd>
            </div>
            <div>
              <dt>Mode</dt>
              <dd>{caps.permissionMode || "default"}</dd>
            </div>
            {caps.effort && (
              <div>
                <dt>Effort</dt>
                <dd>{caps.effort}</dd>
              </div>
            )}
            {S.tokens.context > 0 && (
              <div>
                <dt>Context</dt>
                <dd>{tokens(S.tokens.context)} tokens</dd>
              </div>
            )}
          </dl>

          <h4>Servers and connectors</h4>
          {servers.length ? (
            <ul className="caprail-list">
              {servers.map((s) => {
                const n = caps.tools.filter((t) => t.startsWith(`mcp__${s.name}__`)).length;
                return (
                  <li key={s.name}>
                    <span className={`caprail-dot ${s.status}`} />
                    <span className="caprail-name" title={s.name}>
                      {serverName(s.name)}
                    </span>
                    <span className="muted">
                      {STATUS_LABEL[s.status] ?? s.status}
                      {n > 0 && ` · ${n} tool${n === 1 ? "" : "s"}`}
                      {s.source && ` · ${SOURCE_LABEL[s.source] ?? s.source}`}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">None. Add MCP servers in Claude Code; they show up here.</p>
          )}

          {skills.length > 0 && <Chips title="Skills" items={skills} />}
          {caps.agents.length > 0 && <Chips title="Sub-agents" items={caps.agents} />}
          {caps.plugins.length > 0 && <Chips title="Plugins" items={caps.plugins} />}

          <div className="caprail-setup">
            {uncovered.length ? (
              <p>
                {uncovered.length} tool{uncovered.length === 1 ? " uses" : "s use"} the default look.
              </p>
            ) : (
              <p className="muted">
                {S.toolkit.length
                  ? `Every tool has a look (${S.toolkit.length} toolkit entries).`
                  : "Nothing to tailor yet."}
              </p>
            )}
            {uncovered.length > 0 && (
              <button
                type="button"
                className="primary"
                disabled={!canSetup}
                onClick={() => void runSetup()}
                title={
                  canSetup
                    ? "Ask Claude to tailor how these tools are drawn"
                    : "Available when the agent is idle in a live session"
                }
              >
                Run /setup
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Chips({ title, items }: { title: string; items: string[] }) {
  return (
    <>
      <h4>{title}</h4>
      <div className="caprail-chips">
        {items.slice(0, 24).map((x) => (
          <span key={x} className="tag">
            {x}
          </span>
        ))}
        {items.length > 24 && <span className="muted">+{items.length - 24}</span>}
      </div>
    </>
  );
}
