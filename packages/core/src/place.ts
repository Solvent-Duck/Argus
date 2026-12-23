// The address of everything drawn on the canvas. The page puts it on what it draws, a model reads and writes it, and
// going to one opens whatever it is folded into. A session is an agent here, whoever runs it.
//
//   all                                   every repository
//   repo/storefront                       one repository
//   repo/storefront/branch/payments-v2    a branch, a commit or a ticket in it
//   repo/storefront/commit/1a2b3c4
//   repo/storefront/ticket/SHOP-418
//   repo/storefront/file/docs/plan.md     a file in it that agents read or wrote
//   agent/1a2b3c4d                        an agent, by the end of its session's id
//   agent/1a2b3c4d/Xk29dPq1               a card on its canvas, by the end of its id

import type { RepoGroup } from "./repo.ts";

/** Where an address points; nothing set is everything. */
export interface Place {
  /** a repository's key on the fleet */
  repo?: string;
  branch?: string;
  sha?: string;
  ticket?: string;
  file?: string;
  session?: string;
  card?: string;
}

const TAIL = 8;
const tail = (id: string) => id.slice(-TAIL).replace(/^[^a-z0-9]+/i, "") || id;

/** Short names for long ids: the end of each, where no other ends the same. */
export function shortNames(ids: readonly string[]): {
  short: (id: string) => string;
  full: (name: string) => string | undefined;
} {
  const by = new Map<string, string[]>();
  for (const id of new Set(ids)) by.set(tail(id), [...(by.get(tail(id)) ?? []), id]);
  const all = new Set(ids);
  return {
    short: (id) => ((by.get(tail(id))?.length ?? 0) > 1 ? id : tail(id)),
    full: (name) => {
      if (all.has(name)) return name;
      const same = by.get(name) ?? [];
      return same.length === 1 ? same[0] : undefined;
    },
  };
}

// an address is one word, and can stand in a link: what would end either is written as in a URL
const pack = (s: string) => s.replace(/[\s()[\]%]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
const unpack = (s: string) => s.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(Number.parseInt(h, 16)));

const safe = (s: string) => s.replace(/[^\w.-]+/g, "~").replace(/^~+|~+$/g, "") || "none";
/** What each repository is called in an address: its name, or all of where it is when two share the name. */
export function repoNames(groups: readonly RepoGroup[]): ReadonlyMap<string, string> {
  const count = new Map<string, number>();
  for (const g of groups) count.set(safe(g.name), (count.get(safe(g.name)) ?? 0) + 1);
  return new Map(groups.map((g) => [g.key, safe((count.get(safe(g.name)) ?? 0) > 1 ? g.detail || g.name : g.name)]));
}

export interface Addresses {
  /** the address of a place, in full or with ids cut short */
  write(p: Place, short?: boolean): string;
  /** the place at an address, short or full; null when nothing there is known. A card's id is left as it was written. */
  read(path: string): Place | null;
}

/** Addresses among these repositories. */
export function addresses(groups: readonly RepoGroup[]): Addresses {
  const names = repoNames(groups);
  const keys = new Map([...names].map(([k, n]) => [n.toLowerCase(), k]));
  const sessions = shortNames(groups.flatMap((g) => g.sessions.map((f) => f.session.id)));
  return {
    write(p, short = false) {
      if (p.session !== undefined) {
        const id = short ? sessions.short(p.session) : p.session;
        return `agent/${id}${p.card ? `/${pack(p.card)}` : ""}`;
      }
      if (p.repo === undefined) return "all";
      const at = `repo/${names.get(p.repo) ?? safe(p.repo)}`;
      if (p.branch) return `${at}/branch/${pack(p.branch)}`;
      if (p.sha) return `${at}/commit/${short ? p.sha.slice(0, 7) : p.sha}`;
      if (p.file) return `${at}/file/${pack(p.file)}`;
      return p.ticket ? `${at}/ticket/${p.ticket}` : at;
    },
    read(path) {
      const [kind = "", name = "", ...rest] = path
        .trim()
        .replace(/^\/+|\/+$/g, "")
        .split("/");
      if (!kind || kind === "all") return {};
      if (kind === "agent") {
        const session = sessions.full(name);
        const card = unpack(rest.join("/"));
        return session ? { session, ...(card ? { card } : {}) } : null;
      }
      const repo = keys.get(name.toLowerCase());
      if (kind !== "repo" || repo === undefined) return null;
      const [what, ...id] = rest;
      const v = unpack(id.join("/"));
      if (!what) return { repo };
      if (!v) return null;
      if (what === "branch") return { repo, branch: v };
      if (what === "file") return { repo, file: v };
      if (what === "commit") return /^[0-9a-f]{4,64}$/.test(v) ? { repo, sha: v } : null;
      return what === "ticket" ? { repo, ticket: v.toUpperCase() } : null;
    },
  };
}
