// Bridge API client. Every write carries the per-process token from /api/token.

import type {
  AgentProfile,
  AttachmentRef,
  CanvasView,
  ControlResponse,
  EffortName,
  GitCommitDetail,
  PermissionModeName,
  Priority,
  RepoHistory,
  SessionStatus,
  SessionSummary,
  SessionTrail,
  TicketList,
} from "@argus/core";

let token: Promise<string> | null = null;

const getToken = () => {
  token ??= fetch("/api/token")
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`token ${r.status}`))))
    .then((b: { token: string }) => b.token)
    .catch((err) => {
      token = null;
      throw err;
    });
  return token;
};

/** The editable part of an agent profile. */
export type AgentFields = Omit<AgentProfile, "id" | "libraryId">;

/** How often a page in front of someone says so; the bridge believes it for 25 seconds. */
const WATCHING_EVERY_MS = 10_000;

const post = <T>(path: string, body: unknown = {}) => send<T>("POST", path, body);

async function send<T>(method: string, path: string, body: unknown = {}): Promise<T> {
  const r = await fetch(path, {
    method,
    headers: { "content-type": "application/json", "x-argus-token": await getToken() },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error((await r.text()) || `${r.status}`);
  return r.json() as Promise<T>;
}

/** What the navigator does as it answers. */
export type NavEvent =
  | { say: string }
  | { looking: string }
  | { go: { at: string; name: string }[] }
  | { error: string };

export interface SessionSettings {
  permissionMode?: PermissionModeName;
  model?: string;
  effort?: EffortName;
}
export interface ModelChoice {
  value: string;
  displayName: string;
  description?: string;
}

export const api = {
  startSession: (
    prompt: string,
    settings: SessionSettings = {},
    attachments: string[] = [],
    roster?: AgentProfile[],
    agent?: string,
    /** a folder for the agents to work in, by full path; omitted: the session's own scratch folder */
    cwd?: string,
  ) =>
    post<{ id: string }>("/api/sessions", {
      prompt,
      ...settings,
      ...(attachments.length ? { attachments } : {}),
      ...(roster?.length ? { roster } : {}),
      ...(agent ? { agent } : {}),
      ...(cwd ? { cwd } : {}),
    }),
  send: (id: string, text: string, priority: Priority = "next", attachments: string[] = [], agent?: string) =>
    post<{ agent: string } & ({ turn: number } | { queued: string })>(`/api/sessions/${id}/messages`, {
      text,
      priority,
      ...(attachments.length ? { attachments } : {}),
      ...(agent ? { agent } : {}),
    }),
  // ---------- agents ----------
  /** Who an agent can run as: Claude, and the ACP agents the bridge knows. */
  providers: async (): Promise<{ id: string; name: string }[]> => {
    try {
      const r = await fetch("/api/providers");
      return r.ok ? r.json() : [];
    } catch {
      return [];
    }
  },
  library: async (): Promise<AgentProfile[]> => {
    const r = await fetch("/api/agents");
    return r.ok ? r.json() : [];
  },
  libraryCreate: (profile: AgentFields) => post<AgentProfile>("/api/agents", profile),
  libraryUpdate: (id: string, patch: Partial<AgentFields>) => send<AgentProfile>("PUT", `/api/agents/${id}`, patch),
  addAgent: (id: string, from: { libraryId: string } | { profile: AgentFields }) =>
    post<AgentProfile>(`/api/sessions/${id}/agents`, from),
  updateAgent: (id: string, agent: string, patch: Partial<AgentFields>) =>
    send<{ agent: AgentProfile; restartNeeded: boolean }>("PUT", `/api/sessions/${id}/agents/${agent}`, patch),
  removeAgent: (id: string, agent: string) => send("DELETE", `/api/sessions/${id}/agents/${agent}`),
  saveAgent: (id: string, agent: string) => post<AgentProfile>(`/api/sessions/${id}/agents/${agent}/save`),
  /** Stages a file on the bridge; the returned id goes with the next message. */
  upload: async (file: File): Promise<AttachmentRef> => {
    const r = await fetch("/api/attachments", {
      method: "POST",
      headers: { "x-argus-token": await getToken(), "x-filename": encodeURIComponent(file.name) },
      body: file,
    });
    if (!r.ok) throw new Error((await r.text()) || `${r.status}`);
    return r.json() as Promise<AttachmentRef>;
  },
  cancelQueued: (id: string, queueId: string) => post(`/api/sessions/${id}/queue/${queueId}/cancel`),
  settings: (id: string, settings: Omit<SessionSettings, "effort">, agent?: string) =>
    post(`/api/sessions/${id}/settings`, { ...settings, ...(agent ? { agent } : {}) }),
  models: async (id: string, agent?: string): Promise<ModelChoice[]> => {
    const r = await fetch(`/api/sessions/${id}/models${agent ? `?agent=${encodeURIComponent(agent)}` : ""}`);
    return r.ok ? r.json() : [];
  },
  interrupt: (id: string, agent?: string) => post(`/api/sessions/${id}/interrupt`, agent ? { agent } : {}),
  /** Stops a sub-agent or background task by its SDK task id. */
  stopTask: (id: string, taskId: string, agent?: string) =>
    post(`/api/sessions/${id}/tasks/${encodeURIComponent(taskId)}/stop`, agent ? { agent } : {}),
  close: (id: string) => post(`/api/sessions/${id}/close`),
  // ---------- past sessions ----------
  sessions: async (): Promise<SessionSummary[]> => {
    const r = await fetch("/api/sessions");
    return r.ok ? r.json() : [];
  },
  /** A repository's branches and recent commits, by its folder; null when git has none to show. */
  history: async (repo: string): Promise<RepoHistory | null> => {
    const r = await fetch(`/api/history?repo=${encodeURIComponent(repo)}`);
    return r.ok ? r.json() : null;
  },
  /** The tickets of a repository, by its folder; null when it has no tracker. */
  tickets: async (repo: string): Promise<TicketList | null> => {
    const r = await fetch(`/api/tickets?repo=${encodeURIComponent(repo)}`);
    return r.ok ? r.json() : null;
  },
  /** The text a file has now that a session read or wrote; null when it is not on this machine. */
  file: async (session: string, path: string): Promise<string | null> => {
    const r = await fetch(`/api/file?session=${encodeURIComponent(session)}&path=${encodeURIComponent(path)}`);
    return r.ok ? ((await r.json()) as { text: string }).text : null;
  },
  /** What a session read, did and committed. */
  trail: async (id: string): Promise<SessionTrail | null> => {
    const r = await fetch(`/api/trail?id=${encodeURIComponent(id)}`);
    return r.ok ? r.json() : null;
  },
  commit: async (repo: string, sha: string): Promise<GitCommitDetail | null> => {
    const r = await fetch(`/api/commit?repo=${encodeURIComponent(repo)}&sha=${sha}`);
    return r.ok ? r.json() : null;
  },
  /** Asks the navigator, and hands over what it says and does as it comes. */
  navigate: async (
    text: string,
    view: CanvasView,
    fresh: boolean,
    hear: (ev: NavEvent) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> => {
    const r = await fetch("/api/navigator", {
      method: "POST",
      headers: { "content-type": "application/json", "x-argus-token": await getToken() },
      body: JSON.stringify({ text, view, fresh }),
      signal,
    });
    if (!r.ok || !r.body) throw new Error((await r.text()) || `${r.status}`);
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      const lines = (rest + value).split("\n");
      rest = lines.pop() ?? "";
      for (const l of lines) if (l) await hear(JSON.parse(l));
    }
  },
  resume: (id: string) =>
    post<{ id: string; status?: SessionStatus }>(`/api/sessions/${encodeURIComponent(id)}/resume`),
  fork: (id: string) => post<{ id: string; status?: SessionStatus }>(`/api/sessions/${encodeURIComponent(id)}/fork`),
  setMeta: (id: string, meta: { title?: string; tags?: string[] }) =>
    post(`/api/sessions/${encodeURIComponent(id)}/meta`, meta),
  deleteSession: (id: string) => send("DELETE", `/api/sessions/${encodeURIComponent(id)}`),
  respond: (id: string, controlId: string, response: ControlResponse) =>
    post(`/api/sessions/${id}/controls/${controlId}`, { response }),
};

/**
 * Tells the bridge while this page is in front of someone. Codex shows its own prompt only once its hook has let go,
 * so the hook waits for an answer from here only while there is someone here to give it.
 */
export function sayWatching(): void {
  const say = () => {
    if (document.visibilityState === "visible") void post("/api/watching").catch(() => {});
  };
  say();
  setInterval(say, WATCHING_EVERY_MS);
  document.addEventListener("visibilitychange", say);
}
