// Reads a repository's tickets from Linear, for the fleet. Read-only. The key stays in the bridge: the page gets tickets,
// never the key. Which team a repository belongs to comes from its CLAUDE.md (`linear: ARG / Argus`), or else from the
// tickets its sessions' branches name (`arg-61-totals`).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Ticket, type TicketList, ticketIds } from "@argus/core";

const API = "https://api.linear.app/graphql";
const KEEP_MS = 60_000;
const LONGEST = 20_000;

const QUERY = `query($filter: IssueFilter) {
  issues(first: 100, orderBy: updatedAt, filter: $filter) {
    pageInfo { hasNextPage }
    nodes {
      identifier title url branchName description
      state { name type }
      assignee { displayName }
      cycle { number name isActive }
      inverseRelations(first: 20) { nodes { type issue { identifier } } }
    }
  }
}`;

interface Issue {
  identifier: string;
  title: string;
  url: string;
  branchName?: string;
  description?: string | null;
  state: { name: string; type: string };
  assignee?: { displayName: string } | null;
  cycle?: { number: number; name?: string | null; isActive: boolean } | null;
  inverseRelations: { nodes: { type: string; issue: { identifier: string } }[] };
}
export interface Issues {
  issues: { pageInfo: { hasNextPage: boolean }; nodes: Issue[] };
}

/** The team and project a repository names in its CLAUDE.md. */
export function linearOf(repo: string): { team: string; project: string } | null {
  let text = "";
  try {
    text = readFileSync(join(repo, "CLAUDE.md"), "utf8");
  } catch {
    return null; // it has none
  }
  const m = /^linear:[ \t]*([A-Za-z][A-Za-z0-9]*)[ \t]*(?:\/[ \t]*([^\r\n]+?))?[ \t]*$/m.exec(text);
  return m?.[1] ? { team: m[1].toUpperCase(), project: m[2] ?? "" } : null;
}

/** What to ask for: the cycle in hand, what is open, what was finished lately, and whatever an agent is on. */
export function filterFor(at: { team: string; project: string } | null, named: readonly string[]) {
  const parts = named.map((id) => id.split("-") as [string, string]);
  const teams = at ? [at.team] : [...new Set(parts.map(([team]) => team))];
  if (!teams.length) return null;
  const numbers = parts.filter(([team]) => teams.includes(team)).map(([, n]) => Number(n));
  const named_ = numbers.length ? [{ number: { in: numbers } }] : [];
  const current = [
    { cycle: { isActive: { eq: true } } },
    { state: { type: { in: ["started", "unstarted"] } } },
    { completedAt: { gt: "-P2W" } },
  ];
  // a ticket an agent is on shows whatever project it is in
  const inProject = at?.project
    ? [{ and: [{ project: { name: { eqIgnoreCase: at.project } } }, { or: current }] }]
    : current;
  return { team: { key: { in: teams } }, or: [...inProject, ...named_] };
}

const KIND: Record<string, Ticket["kind"]> = { started: "doing", completed: "done" };

export function ticketsFrom({ issues }: Issues, project = ""): TicketList {
  const cycle = issues.nodes.find((i) => i.cycle?.isActive)?.cycle;
  const tickets = issues.nodes
    .filter((i) => i.state.type !== "canceled" && i.state.type !== "duplicate")
    .map((i): Ticket => {
      const text = i.description ?? "";
      return {
        id: i.identifier,
        title: i.title,
        url: i.url,
        state: i.state.name,
        kind: KIND[i.state.type] ?? "todo",
        blockedBy: i.inverseRelations.nodes.filter((r) => r.type === "blocks").map((r) => r.issue.identifier),
        description: text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text,
        ...(i.assignee ? { assignee: i.assignee.displayName } : {}),
        ...(i.branchName ? { branch: i.branchName } : {}),
      };
    });
  return {
    source: "Linear",
    about: cycle ? cycle.name || `Cycle ${cycle.number}` : project,
    tickets,
    more: issues.pageInfo.hasNextPage,
  };
}

const none = (note: string): TicketList => ({ source: "Linear", about: "", tickets: [], more: false, note });

export class Linear {
  private known = new Map<string, { at: number; list: Promise<TicketList> }>();
  private key: string;
  private file: string;
  private ask: typeof fetch;

  /** `file`: a recorded answer to give instead of asking Linear, for a bridge that must call nothing. */
  constructor(key: string, file = "", ask: typeof fetch = fetch) {
    this.key = key;
    this.file = file;
    this.ask = ask;
  }

  /** The tickets of a repository whose sessions name these branches and tasks; null when it has nothing to do with Linear. */
  async tickets(repo: string, names: readonly string[], now = Date.now()): Promise<TicketList | null> {
    const at = linearOf(repo);
    const filter = filterFor(at, [...new Set(names.flatMap(ticketIds))].sort());
    if (!filter) return null;
    if (this.file) return this.recorded(at?.project);
    // a branch that happens to look like a ticket is no reason to ask for a key
    if (!this.key) return at ? none("Add LINEAR_API_KEY to .env and restart Argus to see its tickets.") : null;
    const question = JSON.stringify({ query: QUERY, variables: { filter } });
    const hit = this.known.get(question);
    if (hit && now - hit.at < KEEP_MS) return hit.list;
    const list = this.fetch(question, at?.project).catch((err) => none(`Linear: ${(err as Error).message}`));
    this.known.set(question, { at: now, list });
    for (const [q, k] of this.known) if (now - k.at >= KEEP_MS) this.known.delete(q);
    return list;
  }

  private async fetch(body: string, project?: string): Promise<TicketList> {
    const r = await this.ask(API, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: this.key },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    if (r.status === 401) throw new Error("the key in LINEAR_API_KEY was not accepted.");
    const got = (await r.json().catch(() => null)) as { data?: Issues; errors?: { message: string }[] } | null;
    if (!r.ok || !got?.data) throw new Error(got?.errors?.[0]?.message ?? `answered ${r.status}.`);
    return ticketsFrom(got.data, project);
  }

  private recorded(project?: string): TicketList | null {
    try {
      return ticketsFrom((JSON.parse(readFileSync(this.file, "utf8")) as { data: Issues }).data, project);
    } catch {
      return null; // none was recorded
    }
  }
}
