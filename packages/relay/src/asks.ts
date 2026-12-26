// Requests that agents' hooks hold open for a person's answer, and the answers on their way back. Used by the relay
// and by the bridge's own ingest listener (`packages/bridge/src/ingest.ts`), so a hook speaks to both the same way:
//
//   POST   /asks/<id>   it waits for an answer; says whether anyone has Argus in front of them
//   GET    /asks/<id>   the answer, as soon as there is one; without one the request ends after a while, to be made again
//   DELETE /asks/<id>   it has its answer, or no longer waits for one
//
// Ids are random and only the person's bridge reads them, so nobody else can ask after a request. How an answer gets
// in is not here: the relay takes one only with the bridge's token, and the listener has it from the bridge directly.
// Everything is in memory. After a restart a hook that still waits asks again, which opens its request again.

import type { IncomingMessage, ServerResponse } from "node:http";

export const ASK_ID = /^ask-\d{1,10}-[0-9a-f]{16}$/;

/** How long one GET waits, how long a hook may be silent before it is taken for gone, and how long it has to take an answer. */
export const ASK_MS = { wait: 20_000, lapse: 30_000, take: 8000 };
/** How many requests are kept, open and over. */
const MAX = 1000;

interface Open {
  seen: number;
  /** the GET waiting for the answer now */
  waiter: ((answer: string | null) => void) | null;
  answer: { text: string; taken: (yes: boolean) => void } | null;
}

export class Asks {
  private open = new Map<string, Open>();
  private ended = new Set<string>();
  private ms: typeof ASK_MS;
  /** whether a person has Argus in front of them */
  watched: () => boolean;

  constructor(watched: () => boolean, ms: Partial<typeof ASK_MS> = {}) {
    this.watched = watched;
    this.ms = { ...ASK_MS, ...ms };
  }

  /** The requests that wait now, and those that lately stopped. One in neither list is not known here. */
  list(): { open: string[]; over: string[] } {
    for (const [id, a] of this.open) if (!a.waiter && Date.now() - a.seen > this.ms.lapse) this.end(id, false);
    return { open: [...this.open.keys()], over: [...this.ended] };
  }

  /** A hook waits, or still waits. */
  hold(id: string): Open {
    let a = this.open.get(id);
    if (!a) {
      a = { seen: 0, waiter: null, answer: null };
      this.open.set(id, a);
      this.ended.delete(id);
      const oldest = this.open.keys().next().value;
      if (this.open.size > MAX && oldest) this.end(oldest, false);
    }
    a.seen = Date.now();
    return a;
  }

  /** The answer to a request, once there is one; null when it is time to ask again. */
  wait(id: string, gone: (fn: () => void) => void): Promise<string | null> {
    const a = this.hold(id);
    // a hook has one request at a time: an earlier one was cut off on its way
    a.waiter?.(null);
    if (a.answer) return Promise.resolve(a.answer.text);
    return new Promise((resolve) => {
      const done = (answer: string | null) => {
        clearTimeout(timer);
        if (a.waiter === done) a.waiter = null;
        a.seen = Date.now();
        resolve(answer);
      };
      const timer = setTimeout(() => done(null), this.ms.wait);
      a.waiter = done;
      gone(() => done(null));
    });
  }

  /** The hook took its answer (`took`), or no longer waits. */
  end(id: string, took = true): void {
    const a = this.open.get(id);
    this.open.delete(id);
    this.ended.add(id);
    const oldest = this.ended.values().next().value;
    if (this.ended.size > MAX && oldest) this.ended.delete(oldest);
    a?.answer?.taken(took);
    a?.waiter?.(null);
  }

  /** Gives a request its answer. True once its hook has said that it has it; an answer nobody takes is thrown away. */
  give(id: string, text: string): Promise<boolean> {
    this.list();
    const a = this.open.get(id);
    // the first answer stands
    if (!a || a.answer) return Promise.resolve(false);
    return new Promise((resolve) => {
      const taken = (yes: boolean) => {
        clearTimeout(timer);
        a.answer = null;
        resolve(yes);
      };
      const timer = setTimeout(() => taken(false), this.ms.take);
      a.answer = { text, taken };
      a.waiter?.(text);
    });
  }

  /** Answers a hook's request to `/asks/<id>`, which has already shown its token. False when it is not one. */
  async serve(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    const id = /^\/asks\/([^/]+)$/.exec(path)?.[1] ?? "";
    if (!ASK_ID.test(id)) return false;
    const say = (answer: string | null) => {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(`{"watching":${this.watched()}${answer ? `,"answer":${answer}` : ""}}`);
    };
    if (req.method === "POST") {
      this.hold(id);
      say(null);
    } else if (req.method === "GET") {
      say(await this.wait(id, (fn) => res.once("close", fn)));
    } else if (req.method === "DELETE") {
      // it says so when it stopped waiting without taking the answer
      this.end(id, !/[?&]left=1/.test(req.url ?? ""));
      res.writeHead(204).end();
    } else return false;
    return true;
  }
}
