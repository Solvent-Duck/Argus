// Where runs come from: the bundled sample, the bridge's recordings, dropped files, and live sessions.

import {
  type AgentEvent,
  type ArgusPartial,
  type ArgusSessionState,
  DEFAULT_AGENT,
  parseJsonl,
  type SessionSummary,
  syntheticSession,
  upgradeEvent,
  waitingAfter,
} from "@argus/core";
import sampleJsonl from "../../../../fixtures/runs/sample-oil-gas.jsonl?raw";
import { api, sayWatching } from "./api.ts";
import { appendLive, goLive, leaveLive, load } from "./player.ts";
import { type AgentView, addRun, type BridgeInfo, get, preferredAgentView, set, setView } from "./store.ts";

const local = new Map<string, () => AgentEvent[]>([
  ["new", () => []],
  ["sample", () => parseJsonl(sampleJsonl)],
  // a generated 10-turn session (~1.3k events) for checking the canvas at scale
  ["synthetic", () => syntheticSession({ turns: 10, callsPerTurn: 45 })],
]);

let started = false;
/** sessions this page left while they were working: it does not follow them again until they are reopened */
const left = new Set<string>();

export function initRuns(): void {
  if (started) return; // StrictMode mounts effects twice in development
  started = true;
  addRun({ value: "sample", label: "Sample · oil & gas (Oct 14)" }, true);
  addRun({ value: "synthetic", label: "Stress test · 10 turns, 1.3k events" });
  load(local.get("sample")?.() ?? []);
  void connectBridge();
}

export async function selectRun(value: string): Promise<void> {
  if (value === "live") {
    const s = get().session;
    if (s) attach(s.id);
    return;
  }
  leaveLive();
  set({ runId: value });
  const fromMemory = local.get(value);
  if (fromMemory) return load(fromMemory());
  if (value.startsWith("rec:")) {
    const r = await fetch(`/api/recordings/${encodeURIComponent(value.slice(4))}`);
    if (!r.ok) return set({ notice: `Could not load that recording (${r.status}).` });
    load(parseJsonl(await r.text()));
  }
}

/**
 * Clears the canvas and chat for a new conversation. An idle session is ended; one that is working is left to
 * carry on in the background, where the Fleet shows it and reopens it.
 */
export async function newChat(): Promise<void> {
  const s = get().session;
  if (s && (s.status === "running" || s.status === "requires_action")) {
    left.add(s.id);
    stream?.close();
    stream = null;
    set({ session: null, partial: null });
  } else if (s && s.status !== "closed") {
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
  leaveLive();
  load(structuredClone(list));
}

// ---------- bridge ----------

async function connectBridge(): Promise<void> {
  let info: BridgeInfo;
  try {
    const r = await fetch("/api/health");
    if (!r.ok) throw new Error(r.statusText);
    info = await r.json();
  } catch {
    // static hosting: recordings only, so there is no fleet to look at
    if (get().view === "fleet") set({ view: "board" });
    return;
  }
  set({ bridge: info });
  // with a bridge you can ask your own questions, so open on a blank chat unless you already picked a run
  addRun({ value: "new", label: "New chat" }, get().runId === "sample" && !get().session);
  if (get().runId === "new") load([]);
  void refreshRecordings();

  sayWatching();

  // Session lifecycle: follow whichever open session becomes active.
  const life = new EventSource("/api/events");
  // after the bridge restarts, the session this page showed is gone from memory: say so, and how to resume it
  life.onopen = async () => {
    const s = get().session;
    if (!s || s.status === "closed") return;
    try {
      const h = await (await fetch("/api/health")).json();
      // still open on the bridge, in front or in the background
      if (h.active?.id === s.id || (Array.isArray(h.open) && h.open.includes(s.id))) return;
      set({ session: { id: s.id, status: "closed" }, partial: null });
      if (!h.active)
        set({ notice: "The bridge restarted. Open Sessions to resume this conversation where it left off." });
    } catch {
      /* the next reconnect tries again */
    }
  };
  life.onmessage = (m) => {
    const tick = parse(m.data);
    // some session's summary changed: the fleet reads the list again
    if (tick?.type === "argus" && tick.subtype === "fleet") return set({ fleetRev: get().fleetRev + 1 });
    const ev = tick as ArgusSessionState | null;
    if (ev?.type !== "argus" || ev.subtype !== "session") return;
    const mine = get().session;
    if (mine?.id === ev.id) {
      set({ session: { id: ev.id, status: ev.state } });
      if (ev.state === "closed") {
        set({ partial: null });
        void refreshRecordings();
      }
    } else if (ev.active && ev.state !== "closed" && !left.has(ev.id) && (!mine || mine.status === "closed")) {
      // a page with no session of its own follows the one the bridge last started; one that is on a session
      // stays there while others work in the background
      set({ session: { id: ev.id, status: ev.state } });
      attach(ev.id);
    }
  };
}

let stream: EventSource | null = null;

/**
 * Shows a live session on the canvas, catching up on what already happened, then following along. `watching` is a
 * session started outside Argus: followed the same way, but with no session here to send messages to.
 */
function attach(id: string, watching = false): void {
  stream?.close();
  left.delete(id);
  set({ asks: [], ...(watching ? { watching: id, session: null, partial: null } : { watching: null }) });
  addRun({ value: "live", label: "Live session" });
  goLive();
  // EventSource resends Last-Event-ID on reconnect, so drops resume without gaps.
  const es = new EventSource(`/api/sessions/${encodeURIComponent(id)}/events`);
  stream = es;
  es.onmessage = (m) => {
    if (stream !== es || get().mode !== "live") return;
    const ev = parse(m.data);
    if (!ev) return;
    // the answer as it types is shown beside the timeline, never added to it
    if (ev.type === "argus" && ev.subtype === "partial") {
      const t = ev as ArgusPartial;
      set({ partial: { agent: t.agent ?? DEFAULT_AGENT, message: t.message, text: t.text } });
      return;
    }
    // a document as it types is shown on the document
    if (ev.type === "argus" && ev.subtype === "drafting") return;
    const p = get().partial;
    if (
      p &&
      (ev.agent ?? DEFAULT_AGENT) === p.agent &&
      (ev.type === "result" || (ev.type === "assistant" && isMain(ev)))
    )
      set({ partial: null });
    // its hooks report a request with its status, which is no part of the run itself
    if (watching) {
      const asks = waitingAfter(get().asks, ev);
      if (asks !== get().asks) set({ asks });
    }
    appendLive(ev);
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

const isMain = (ev: AgentEvent) => !(ev as { parent_tool_use_id?: unknown }).parent_tool_use_id;

/** Opens a session from the fleet: followed live if it is running somewhere, as it ended if it is over. */
export async function openFleetSession(s: SessionSummary, view: AgentView = preferredAgentView()): Promise<void> {
  if (s.origin === "external") attach(s.id, true);
  else if (s.open) await reopen(s.id, "resume");
  else await openRecording(s.id);
  setView(view);
  set({ nav: null });
}

/** Turns the panel to a session's chat, picking the session up again if it had ended; the canvas stays where it is. */
export async function talkTo(s: SessionSummary): Promise<void> {
  await reopen(s.id, "resume");
  set({ nav: false, sheetOpen: true });
}

/** Opens a recorded session read-only. */
export async function openRecording(id: string): Promise<void> {
  const value = `rec:${id}.jsonl`;
  addRun({ value, label: id });
  set({ sessionsOpen: false });
  await selectRun(value);
}

/** Resumes or forks a recorded session; the bridge makes it active and the page follows it live. */
export async function reopen(id: string, how: "resume" | "fork"): Promise<void> {
  try {
    const r = how === "resume" ? await api.resume(id) : await api.fork(id);
    set({ session: { id: r.id, status: r.status ?? "idle" }, sessionsOpen: false });
    attach(r.id);
  } catch (err) {
    set({ notice: `Could not ${how} that session: ${(err as Error).message}` });
  }
}

function parse(data: string): AgentEvent | null {
  try {
    return upgradeEvent(JSON.parse(data));
  } catch {
    return null;
  }
}

/** Opens another session by id, from the canvas of the one that started it or that it started. */
export async function openSession(id: string): Promise<void> {
  const s = (await api.sessions()).find((x) => x.id === id);
  if (!s) return set({ notice: "That session is no longer in the list." });
  try {
    await openFleetSession(s);
  } catch (err) {
    set({ notice: `Could not open that session: ${(err as Error).message}` });
  }
}
