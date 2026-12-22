// One session on the fleet, as the list and the canvas both draw it: who runs it, its task, what it was asked and
// what it is doing. Clicking it looks into the session beside the fleet; a double click, or Open there, goes to it.

import type { FleetSession, SessionSummary } from "@argus/core";
import { openFleetSession } from "../engine/runs.ts";
import { set, useApp } from "../engine/store.ts";

const PROVIDER: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  antigravity: "Antigravity",
};

/** Who runs the session: the provider's product for a watched one; for one started here Argus, and on whom. */
export function startedBy(s: SessionSummary): string {
  const name = PROVIDER[s.provider ?? ""] ?? s.provider;
  if (s.origin === "external") return name ?? "External";
  return name && s.provider !== "claude" ? `Argus · ${name}` : "Argus";
}

function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** What the session is doing, in a line. */
export function statusLine(f: FleetSession, now: number): string {
  const s = f.session;
  if (f.attention === "input") return "Waiting for someone";
  if (f.attention === "active") return s.verb || "Working";
  if (s.status === "running") return `Quiet since ${ago(s.updated, now)}`;
  return `${s.status === "closed" || !s.status ? "Ended" : "Finished its turn"} ${ago(s.updated, now)}`;
}

/** Opens a session's canvas; says so if it cannot. */
export async function openTile(s: SessionSummary): Promise<void> {
  try {
    await openFleetSession(s);
  } catch (err) {
    set({ notice: `Could not open that session: ${(err as Error).message}` });
  }
}

export function Tile({ f, now, within }: { f: FleetSession; now: number; within: string }) {
  const s = f.session;
  const peeked = useApp((x) => x.peek === s.id);
  // a session started by another can run on a branch of its own: say so where it differs from its group's
  const elsewhere = s.branch && !within.endsWith(s.branch) ? s.branch : "";
  return (
    <button
      type="button"
      className={`fleet-tile ${f.attention}`}
      data-session={s.id}
      aria-pressed={peeked}
      title={s.title}
      onClick={() => set({ peek: s.id })}
      onDoubleClick={() => void openTile(s)}
    >
      <span className="fleet-tile-top">
        <span className={`fleet-by${s.origin === "external" ? " external" : ""}`}>{startedBy(s)}</span>
        {s.task && <span className="fleet-task">{s.task}</span>}
        {s.host && (
          <span className="fleet-task" title="The machine this session runs on">
            {s.host}
          </span>
        )}
        {elsewhere && (
          <span className="fleet-task" title="The branch this session is on">
            {elsewhere}
          </span>
        )}
      </span>
      <span className="fleet-title">{s.title}</span>
      <span className="fleet-status">
        <span className="fleet-dot" aria-hidden="true" />
        {statusLine(f, now)}
      </span>
      <span className="fleet-facts">
        {[
          `${s.turns} turn${s.turns === 1 ? "" : "s"}`,
          s.agents.length > 1 ? `${s.agents.length} agents` : "",
          f.children.length ? `started ${f.children.length}` : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </button>
  );
}

export const BranchGlyph = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    aria-hidden="true"
  >
    <circle cx="4" cy="3.5" r="1.8" />
    <circle cx="4" cy="12.5" r="1.8" />
    <circle cx="12" cy="5.5" r="1.8" />
    <path d="M4 5.3v5.4M12 7.3c0 2.6-3 2.2-6.2 3.4" />
  </svg>
);
