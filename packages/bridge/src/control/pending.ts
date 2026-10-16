// Requests the agent is blocked on until the user answers: permission prompts, questions, plan approval,
// MCP elicitations. Each request is emitted as an event, so every open tab sees it and recordings keep it;
// the first answer wins.

import type { AgentEvent, ArgusControlRequest, ControlResponse } from "@argus/core";

type Request = Omit<ArgusControlRequest, "type" | "subtype" | "id" | "_t" | "seq">;

interface Pending {
  kind: Request["kind"];
  resolve: (r: ControlResponse | null) => void;
}

export class PendingControls {
  private pending = new Map<string, Pending>();
  private n = 0;
  private emit: (ev: AgentEvent) => void;
  private onChange: () => void;
  private prefix: string;

  /**
   * `prefix` makes ids unique across the agents of a workspace, e.g. `analyst.c3`. `after` continues the numbering
   * of a resumed session, so new requests never reuse a recorded id.
   */
  constructor(emit: (ev: AgentEvent) => void, onChange: () => void = () => {}, prefix = "", after = 0) {
    this.emit = emit;
    this.onChange = onChange;
    this.prefix = prefix;
    this.n = after;
  }

  get size(): number {
    return this.pending.size;
  }

  /** Emits a request and waits for an answer. Resolves null if cancelled or aborted. */
  request(req: Request, signal?: AbortSignal): Promise<ControlResponse | null> {
    const id = `${this.prefix}c${++this.n}`;
    return new Promise((resolve) => {
      this.pending.set(id, { kind: req.kind, resolve });
      this.emit({ type: "argus", subtype: "control_request", id, ...req });
      this.onChange();
      signal?.addEventListener("abort", () => this.cancel(id, "The agent withdrew the request."), { once: true });
    });
  }

  /** Answers a pending request. Returns false if it is unknown, already answered, or the wrong kind. */
  respond(id: string, response: ControlResponse): boolean {
    const p = this.pending.get(id);
    if (!p || p.kind !== response.kind) return false;
    this.pending.delete(id);
    this.emit({ type: "argus", subtype: "control_response", id, response });
    p.resolve(response);
    this.onChange();
    return true;
  }

  cancel(id: string, reason: string): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    this.emit({ type: "argus", subtype: "control_cancelled", id, reason });
    p.resolve(null);
    this.onChange();
  }

  cancelAll(reason: string): void {
    for (const id of [...this.pending.keys()]) this.cancel(id, reason);
  }
}
