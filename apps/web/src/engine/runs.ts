// Where runs come from: the bundled sample, the bridge's recordings, dropped files, and live sessions.

import { type AgentEvent, type ArgusSessionState, parseJsonl, syntheticSession, upgradeEvent } from "@argus/core";
import sampleJsonl from "../../../../fixtures/runs/sample-oil-gas.jsonl?raw";
import { api } from "./api.ts";
import { appendLive, goLive, goReplay, load } from "./player.ts";
import { addRun, type BridgeInfo, get, set } from "./store.ts";

const local = new Map<string, () => AgentEvent[]>([
  ["new", () => []],
  ["sample", () => parseJsonl(sampleJsonl)],
  // a generated 10-turn session (~1.3k events) for checking the canvas at scale
  ["synthetic", () => syntheticSession({ turns: 10, callsPerTurn: 45 })],
]);

let started = false;

export function initRuns(): void {
  if (started) return; // StrictMode mounts effects twice in development
  started = true;
  addRun({ value: "sample", label: "Sample · oil & gas (Oct 14)" }, true);
  addRun({ value: "synthetic", label: "Stress test · 10 turns, 1.3k events" });
  load(local.get("sample")?.() ?? [], { at: "end" });
  void connectBridge();
}

export async function selectRun(value: string): Promise<void> {
  if (value === "live") {
    const s = get().session;
    if (s) attach(s.id);
    return;
  }
  goReplay();
  set({ runId: value });
  const fromMemory = local.get(value);
  if (fromMemory) return load(fromMemory(), { at: "end" });
  if (value.startsWith("rec:")) {
    const r = await fetch(`/api/recordings/${encodeURIComponent(value.slice(4))}`);
    if (!r.ok) return set({ notice: `Could not load that recording (${r.status}).` });
    load(parseJsonl(await r.text()), { at: "end" });
  }
}

/** Clears the canvas and chat for a new conversation, ending the open session if it is idle. */
export async function newChat(): Promise<void> {
  const s = get().session;
  if (s && s.status !== "closed") {
    try {
      await api.close(s.id);
    } catch (err) {
      return set({ notice: `Could not end the session: ${(err as Error).message}` });
    }
  }
  addRun({ value: "new", label: "New chat" });
  await selectRun("new");
}

export async function openFile(f: File): Promise<void> {
  const list = parseJsonl(await f.text());
  if (!list.length) return set({ notice: `${f.name} has no events in it.` });
  const key = `file:${f.name}`;
  local.set(key, () => structuredClone(list));
  addRun({ value: key, label: f.name }, true);
  goReplay();
  load(structuredClone(list), { at: "start", autoplay: true });
}

// ---------- bridge ----------

async function connectBridge(): Promise<void> {
  let info: BridgeInfo;
  try {
    const r = await fetch("/api/health");
    if (!r.ok) return;
    info = await r.json();
  } catch {
    return; // static hosting: replay only
  }
  set({ bridge: info });
  // with a bridge you can ask your own questions, so open on a blank chat unless you already picked a run
  addRun({ value: "new", label: "New chat" }, get().runId === "sample" && !get().session);
  if (get().runId === "new") load([]);
  void refreshRecordings();

  // Session lifecycle: follow whichever open session becomes active.
  const life = new EventSource("/api/events");
  life.onmessage = (m) => {
    const ev = parse(m.data) as ArgusSessionState | null;
    if (ev?.type !== "argus" || ev.subtype !== "session") return;
    if (get().session?.id === ev.id) {
      set({ session: { id: ev.id, status: ev.state } });
      if (ev.state === "closed") void refreshRecordings();
    } else if (ev.state !== "closed") {
      set({ session: { id: ev.id, status: ev.state } });
      attach(ev.id);
    }
  };
}

let stream: EventSource | null = null;

/** Shows a live session on the canvas, replaying what already happened, then following along. */
function attach(id: string): void {
  stream?.close();
  addRun({ value: "live", label: "Live session" });
  goLive();
  // EventSource resends Last-Event-ID on reconnect, so drops resume without gaps.
  const es = new EventSource(`/api/sessions/${encodeURIComponent(id)}/events`);
  stream = es;
  es.onmessage = (m) => {
    if (stream !== es || get().mode !== "live") return;
    const ev = parse(m.data);
    if (ev) appendLive(ev);
  };
  es.onerror = () => {
    // the session is gone (bridge restarted); stop retrying
    if (get().session?.status === "closed") es.close();
  };
}

async function refreshRecordings(): Promise<void> {
  try {
    const list: string[] = await (await fetch("/api/recordings")).json();
    for (const n of list) addRun({ value: `rec:${n}`, label: n.replace(/\.jsonl$/, "") });
  } catch {
    /* history is optional */
  }
}

function parse(data: string): AgentEvent | null {
  try {
    return upgradeEvent(JSON.parse(data));
  } catch {
    return null;
  }
}
