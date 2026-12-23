// Going to a card: opens whatever it is folded into, selects it, and has the canvas bring it into view. Every link
// from one thing to another on the canvas (a citation to its source, a step to what came before it) comes here.

import { commitOf, type SessionSummary } from "@argus/core";
import type { MouseEvent } from "react";
import { agentView, currentScene, selectAgent, setFrame, workspace } from "./player.ts";
import { openFleetSession } from "./runs.ts";
import { get, set } from "./store.ts";

/** Shows a card of the selected agent's run, by id. False when the run has no such card. */
export function goTo(id: string): boolean {
  for (let depth = 0; depth < 5; depth++) {
    const n = currentScene().byId.get(id);
    if (!n) return false;
    if (n.id === id && (n.type !== "fold" || n.open)) break;
    // folded away, or a fold itself: open what stands for it, which may itself be inside something
    setFrame(n.type === "fold" ? n.toggle : n.id, true);
  }
  // some things are drawn as part of another card for good (a claim's options): then it is that card
  const shown = currentScene().byId.get(id)?.id ?? id;
  set({ selected: shown, follow: false, reveal: { id: shown } });
  return true;
}

/**
 * A link to a page the agent read shows the source, as the agent saw it; the page itself is one click further. A link
 * to anything else, or one opened with a modifier key, is left to the browser.
 */
export function sourceClick(e: MouseEvent, url: string): void {
  const { view } = get();
  if (e.metaKey || e.ctrlKey || e.shiftKey || (view !== "canvas" && view !== "team")) return;
  const s = agentView().state.srcByUrl.get(url);
  if (s && goTo(s.id)) e.preventDefault();
}

/** Opens a session on its canvas at one step, at the commit with this title, or at a card by its address's id. */
export async function openAt(
  s: SessionSummary,
  at: { step: string } | { commit: string } | { card: string },
): Promise<void> {
  await openFleetSession(s, "canvas");
  if ("card" in at) {
    // another agent of the session than its first is named before the card
    const [, member, id = at.card] = /^([a-z0-9-]+)~(.+)$/.exec(at.card) ?? [];
    for (let i = 0; i < 40; i++) {
      const agent = member ?? workspace.agentIds()[0];
      if (agent && workspace.agentIds().includes(agent)) {
        selectAgent(agent);
        if (goTo(id)) return;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return;
  }
  const find = (agent: string): string | undefined => {
    const S = workspace.peek(agent).state;
    if ("commit" in at) {
      const w = S.work.findLast((x) => commitOf(x) === at.commit);
      return w?.id;
    }
    const [query, work] = [S.queries.find((q) => q.toolId === at.step), S.work.find((w) => w.toolId === at.step)];
    return query?.id ?? work?.id ?? S.sources.find((x) => x.toolIds.includes(at.step))?.id;
  };
  // a live session's events arrive after it opens
  for (let i = 0; i < 40; i++) {
    const owner = workspace.agentIds().find(find);
    const id = owner && find(owner);
    if (id) {
      selectAgent(owner);
      // a commit is a box holding what led to it, except where it is the only step
      const box = `commit:${id}`;
      goTo("commit" in at && currentScene().byId.has(box) ? box : id);
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
