// Bridge API client. Every write carries the per-process token from /api/token.

import type { ControlResponse, Priority } from "@argus/core";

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

export const api = {
  startSession: (prompt: string) => post<{ id: string }>("/api/sessions", { prompt }),
  send: (id: string, text: string, priority: Priority = "next") =>
    post<{ turn: number }>(`/api/sessions/${id}/messages`, { text, priority }),
  interrupt: (id: string) => post(`/api/sessions/${id}/interrupt`),
  close: (id: string) => post(`/api/sessions/${id}/close`),
  respond: (id: string, controlId: string, response: ControlResponse) =>
    post(`/api/sessions/${id}/controls/${controlId}`, { response }),
};
