// Bridge API client. Every write carries the per-process token from /api/token.

import type { AttachmentRef, ControlResponse, EffortName, PermissionModeName, Priority } from "@argus/core";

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

async function post<T>(path: string, body: unknown = {}): Promise<T> {
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-argus-token": await getToken() },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error((await r.text()) || `${r.status}`);
  return r.json() as Promise<T>;
}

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
  startSession: (prompt: string, settings: SessionSettings = {}, attachments: string[] = []) =>
    post<{ id: string }>("/api/sessions", { prompt, ...settings, ...(attachments.length ? { attachments } : {}) }),
  send: (id: string, text: string, priority: Priority = "next", attachments: string[] = []) =>
    post<{ turn: number } | { queued: string }>(`/api/sessions/${id}/messages`, {
      text,
      priority,
      ...(attachments.length ? { attachments } : {}),
    }),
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
  settings: (id: string, settings: Omit<SessionSettings, "effort">) => post(`/api/sessions/${id}/settings`, settings),
  models: async (id: string): Promise<ModelChoice[]> => {
    const r = await fetch(`/api/sessions/${id}/models`);
    return r.ok ? r.json() : [];
  },
  interrupt: (id: string) => post(`/api/sessions/${id}/interrupt`),
  close: (id: string) => post(`/api/sessions/${id}/close`),
  respond: (id: string, controlId: string, response: ControlResponse) =>
    post(`/api/sessions/${id}/controls/${controlId}`, { response }),
};
