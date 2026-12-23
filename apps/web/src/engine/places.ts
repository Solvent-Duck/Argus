// Going to places on the canvas by address, and saying which are in front of you: how the navigator moves the page and
// what it is told of it. Everything the fleet draws carries its address (`data-at`); a card on a run is found by its id.

import {
  type Addresses,
  addresses,
  buildFleet,
  type CanvasView,
  type RepoGroup,
  repoGroups,
  repoKey,
} from "@argus/core";
import { api } from "./api.ts";
import { openAt } from "./goto.ts";
import { workspace } from "./player.ts";
import { get, lookInto, openRepo, sessionShown, set } from "./store.ts";

async function readFleet(): Promise<{ groups: RepoGroup[]; at: Addresses }> {
  const groups = repoGroups(buildFleet(await api.sessions(), Date.now()));
  return { groups, at: addresses(groups) };
}

/**
 * Shows these places. One is opened: a repository on its own, a commit, branch, ticket or agent beside it, a card on
 * its agent's canvas. Several are framed together and lit up. The canvas unfolds whatever they are in (`RepoCanvas`)
 * and moves to them (`Stage`). `nav`: whether the panel shows the navigator there.
 */
export async function goPlaces(paths: readonly string[], nav = true): Promise<void> {
  const { groups, at } = await readFleet();
  const places = paths.flatMap((p) => at.read(p) ?? []);
  const [one] = places;
  if (!one) return set({ notice: "That is no longer on the canvas." });
  const agent = (id: string | undefined) => groups.flatMap((g) => g.sessions).find((f) => f.session.id === id)?.session;
  const s = agent(one.session);
  if (s && one.card && places.every((p) => p.session === s.id)) {
    await openAt(s, { card: one.card });
    return set({ nav: true, lit: [] });
  }
  // a commit is drawn under its full hash
  for (const p of places) {
    const { sha } = p;
    const path = sha && groups.find((g) => g.key === p.repo)?.path;
    if (path) p.sha = (await api.history(path))?.commits.find((c) => c.sha.startsWith(sha))?.sha ?? sha;
  }
  const single = places.length === 1;
  // all in one repository: that one, close up. Repositories themselves are seen among the others
  const keys = new Set(places.map((p) => (p.session ? repoKey(agent(p.session) ?? ({} as never)) : p.repo)));
  const whole = places.some((p) => !p.session && !p.branch && !p.sha && !p.ticket && !p.file);
  const [key] = keys;
  openRepo(keys.size === 1 && key !== undefined && (single || !whole) ? key : null);
  const { repo, branch, sha, ticket, file, session } = one;
  lookInto(
    !single
      ? null
      : session
        ? { session }
        : repo === undefined
          ? null
          : branch
            ? { repo, branch }
            : sha
              ? { repo, sha }
              : ticket
                ? { repo, ticket }
                : file
                  ? { repo, file }
                  : null,
  );
  const going = places.map((p) => at.write({ ...p, card: "" }));
  set({ nav, going, lit: single ? [] : going });
}

const inside = (r: DOMRect, v: DOMRect) =>
  r.width > 0 && r.right > v.left && r.left < v.right && r.bottom > v.top && r.top < v.bottom;
/** What is inside the window, top to bottom. */
function inWindow(frame: string, things: string, name: (el: HTMLElement) => string | undefined): string[] {
  const v = document.querySelector(frame)?.getBoundingClientRect();
  if (!v) return [];
  const seen = [...document.querySelectorAll<HTMLElement>(`${frame} ${things}`)]
    .map((el) => ({ r: el.getBoundingClientRect(), id: name(el) }))
    .filter((x) => x.id && inside(x.r, v))
    .sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left);
  return [...new Set(seen.map((x) => x.id as string))].slice(0, 300);
}

/** What the page has in front of the person, for the navigator. */
export async function canvasView(): Promise<CanvasView> {
  const { view, repo, peek, look, agent, selected } = get();
  if (view === "fleet") {
    const { at } = await readFleet();
    const looked = peek ? at.write({ session: peek }) : look ? at.write(look) : "";
    return {
      at: at.write(repo ? { repo } : {}),
      ...(looked ? { looked } : {}),
      seen: inWindow("#fleet", "[data-at]", (el) => el.dataset.at),
    };
  }
  const id = sessionShown(get());
  // a sample, a dropped file or a new chat: nothing the fleet knows of
  if (!id) return { at: "none", seen: [] };
  // the cards of any agent but the session's first carry its name
  const card = (c: string) =>
    addresses([]).write({ session: id, card: agent === workspace.agentIds()[0] ? c : `${agent}~${c}` });
  return {
    at: `agent/${id}`,
    ...(selected && view === "canvas" ? { looked: card(selected) } : {}),
    seen:
      view === "canvas" ? inWindow("#viewport", ".node[data-id]", (el) => el.dataset.id && card(el.dataset.id)) : [],
  };
}
