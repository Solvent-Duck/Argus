// Collecting from the relay (`packages/relay`): agents the bridge cannot be reached from leave their hook lines
// there, and this asks for the new ones every few seconds and puts them in the inbox, where they are handled like
// any other line from another machine. What a person answers to one of those agents goes back the same way
// (`answer`). The bridge only ever calls out; nothing reaches in. While Argus is local only (`share.ts`) it does not
// call out either.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ControlResponse } from "@argus/core";
import { appendHookLines } from "../ingest.ts";
import type { AskState, FarAsks } from "./inbox.ts";

export interface RelayTarget {
  url: string;
  /** the relay's read token */
  token: string;
}

/** Where the relay is, if this bridge has been told: `ARGUS_RELAY_URL` and `ARGUS_RELAY_TOKEN`, or `relay.json`. */
export function relayTarget(env: NodeJS.ProcessEnv, argusHome: string): RelayTarget | null {
  if (env.ARGUS_RELAY_URL && env.ARGUS_RELAY_TOKEN) return { url: env.ARGUS_RELAY_URL, token: env.ARGUS_RELAY_TOKEN };
  try {
    const v = JSON.parse(readFileSync(join(argusHome, "relay.json"), "utf8")) as { url?: unknown; token?: unknown };
    return typeof v.url === "string" && typeof v.token === "string" && v.url && v.token
      ? { url: v.url, token: v.token }
      : null;
  } catch {
    return null;
  }
}

export class RelayPuller implements FarAsks {
  private target: RelayTarget;
  private dir: string;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  /** how far it has collected, and which run of the relay that count belongs to */
  private cursor: { epoch: string; after: number } = { epoch: "", after: 0 };
  /** the last failure, so the log says it once rather than every few seconds */
  private failing = "";
  /** the requests agents wait on there, as of the last time it was reached */
  private asks: { open: string[]; over: string[] } = { open: [], over: [] };
  /** whether someone has Argus in front of them, which the agents' hooks are told */
  private watching: () => boolean;

  /** whether anything may be exchanged with another machine at all; asked each time, so a change takes effect at once */
  private allowed: () => boolean;

  constructor(
    target: RelayTarget,
    inboxDir: string,
    watching: () => boolean = () => false,
    allowed: () => boolean = () => true,
  ) {
    this.target = target;
    this.watching = watching;
    this.allowed = allowed;
    this.dir = inboxDir;
    try {
      const saved = JSON.parse(readFileSync(this.cursorFile, "utf8")) as { epoch?: unknown; after?: unknown };
      if (typeof saved.epoch === "string" && typeof saved.after === "number")
        this.cursor = { epoch: saved.epoch, after: saved.after };
    } catch {
      /* nothing collected yet */
    }
  }

  private get cursorFile(): string {
    return join(this.dir, "relay-cursor.json");
  }

  start(everyMs = 3000): void {
    void this.pull();
    this.timer = setInterval(() => void this.pull(), everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private at(path: string): string {
    return `${this.target.url.replace(/\/+$/, "")}${path}`;
  }

  state(ask: string): AskState {
    return this.asks.open.includes(ask) ? "open" : this.asks.over.includes(ask) ? "over" : "unknown";
  }

  /** Sends an answer to the hook that waits for it. False when it no longer does. */
  async answer(ask: string, response: ControlResponse): Promise<boolean> {
    if (!this.allowed())
      throw Object.assign(new Error("Argus is local only now, so this has to be answered where it runs."), {
        status: 409,
      });
    let status = 0;
    try {
      const res = await fetch(this.at(`/asks/${ask}/answer`), {
        method: "POST",
        headers: { authorization: `Bearer ${this.target.token}`, "content-type": "application/json" },
        body: JSON.stringify(response),
        signal: AbortSignal.timeout(15_000),
      });
      status = res.status;
    } catch {
      // said below
    }
    if (status === 409) return false;
    if (status !== 204)
      throw Object.assign(new Error("The relay could not pass that on. Try again, or answer it where it runs."), {
        status: 502,
      });
    this.asks = { open: this.asks.open.filter((a) => a !== ask), over: [...this.asks.over, ask] };
    return true;
  }

  /** Asks for the lines after the last one collected and appends them to the inbox. Returns how many it took. */
  async pull(): Promise<number> {
    if (!this.allowed()) {
      this.asks = { open: [], over: [] };
      return 0;
    }
    if (this.busy) return 0;
    this.busy = true;
    try {
      let taken = 0;
      // a full page means there may be more waiting
      for (let pages = 0; pages < 20; pages++) {
        // the count is sent with the run of the relay it belongs to: after a restart the relay ignores it
        const query = `after=${this.cursor.after}&epoch=${encodeURIComponent(this.cursor.epoch)}${this.watching() ? "&watching=1" : ""}`;
        const res = await fetch(this.at(`/pull?${query}`), {
          headers: { authorization: `Bearer ${this.target.token}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`the relay answered ${res.status}`);
        const page = (await res.json()) as { epoch?: string; next?: number; lines?: string[]; asks?: unknown };
        const epoch = String(page.epoch ?? "");
        const lines = Array.isArray(page.lines) ? page.lines : [];
        const asks = page.asks as { open?: unknown; over?: unknown } | undefined;
        const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
        this.asks = { open: ids(asks?.open), over: ids(asks?.over) };
        taken += appendHookLines(this.dir, lines, "relay");
        this.cursor = { epoch, after: typeof page.next === "number" ? page.next : 0 };
        if (lines.length) writeFileSync(this.cursorFile, JSON.stringify(this.cursor));
        if (!lines.length) break;
      }
      if (this.failing) console.log("relay: reachable again");
      this.failing = "";
      return taken;
    } catch (err) {
      const why = (err as Error).message;
      if (why !== this.failing) console.warn(`relay: could not collect (${why}); trying again every few seconds`);
      this.failing = why;
      return 0;
    } finally {
      this.busy = false;
    }
  }
}
