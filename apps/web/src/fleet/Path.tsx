// Where you are, from all repositories down to this agent, in the same place on every canvas. Each name goes back out to
// that level; so do Escape and zooming out past the edge of what is drawn (`Stage`, `Viewport`).

import { repoGroups, repoKey } from "@argus/core";
import { Fragment, useEffect, useRef } from "react";
import { isTyping } from "../canvas/camera.ts";
import { ALL_AGENTS, get, openRepo, sessionShown, useApp } from "../engine/store.ts";
import { useFleet } from "./useFleet.ts";

interface Step {
  id: string;
  name: string;
  /** goes there; missing for where you are */
  go?: () => void;
}

export function useWhere(): { steps: Step[]; waiting: number } {
  const { list, fleet } = useFleet();
  const view = useApp((s) => s.view);
  const repo = useApp((s) => s.repo);
  const agents = useApp((s) => s.agents);
  const id = useApp(sessionShown);
  const run = useApp((s) => s.runs.find((r) => r.value === s.runId)?.label);
  const groups = repoGroups(fleet);
  const inFleet = view === "fleet";
  const s = inFleet ? undefined : list?.find((x) => x.id === id);
  const key = inFleet ? repo : s ? repoKey(s) : null;
  const group = groups.find((g) => g.key === key);
  // up from an agent is the list you came to it from, or else those on its branch
  const branch = inFleet || (agents && repo === key) ? agents : s?.branch || ALL_AGENTS;

  const steps: Step[] = [{ id: "all", name: "All repositories", go: () => openRepo(null) }];
  if (group) {
    steps.push({ id: "repo", name: group.name, go: () => openRepo(group.key) });
    if (branch) {
      const name = branch === ALL_AGENTS ? "Agents" : branch;
      steps.push({ id: "agents", name, go: () => openRepo(group.key, branch) });
    }
  } else if (inFleet && key !== null) steps.push({ id: "repo", name: key.split("/").at(-1) || key });
  if (!inFleet) steps.push({ id: "agent", name: s?.title || run || "New chat" });
  // where you are leads nowhere
  delete steps.at(-1)?.go;
  const others = groups.flatMap((g) => g.sessions).filter((f) => f.attention === "input" && f.session.id !== id);
  return { steps, waiting: others.length };
}

/** One level out, if there is one. */
export const goOut = (steps: readonly Step[]): void => steps.at(-2)?.go?.();

export function Path() {
  const { steps, waiting } = useWhere();
  const inFleet = useApp((s) => s.view === "fleet");
  const latest = useRef(steps);
  latest.current = steps;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // a dialog or a menu closes on its own, and that is all the press does
      if (document.querySelector('dialog[open], [role="dialog"], [role="listbox"], [role="menu"]')) return;
      const { peek, look, selected, view } = get();
      const el = e.target instanceof Element ? e.target : document.body;
      if (e.key !== "Escape" || isTyping(e)) return;
      if (el !== document.body && !el.closest("#fleet, #viewport, #glance")) return;
      // the first press closes what is open here
      if (view === "fleet" ? peek || look : selected) return;
      goOut(latest.current);
    };
    // before what is open hears of it, and closes
    window.addEventListener("keydown", key, { capture: true });
    return () => window.removeEventListener("keydown", key, { capture: true });
  }, []);
  return (
    <nav className="path" aria-label="Where you are">
      {steps.map((s, i) => (
        <Fragment key={s.id}>
          {i > 0 && <span aria-hidden="true">/</span>}
          {s.go ? (
            <button type="button" className="path-up" title={`Out to ${s.name}`} onClick={s.go}>
              {s.name}
            </button>
          ) : (
            <strong title={s.name}>{s.name}</strong>
          )}
          {i === 0 && !inFleet && waiting > 0 && <span className="path-waiting">{waiting} waiting</span>}
        </Fragment>
      ))}
    </nav>
  );
}
