// The Board: every agent in the workspace at once, one widget each, for watching them passively.
// A widget says what its agent needs from you (an answer, a review of finished work), what it is doing,
// or what it last produced, and is sized by how much it needs you. Renderers consume `BoardWidget`s,
// never `RunState`.

import type { AgentProfile } from "./events.ts";
import { buildStages, type Stage, type StageItem } from "./stages.ts";
import { type Control, figureTrace, type RunState, visualTrace } from "./state.ts";
import { stripMarkers } from "./text.ts";

/**
 * What an agent needs from you, most urgent first: `input` (blocked on a question or permission),
 * `review` (finished work you haven't looked at), `active` (working), `idle` (finished and seen),
 * `empty` (never asked anything).
 */
export type Attention = "input" | "review" | "active" | "idle" | "empty";
/** `l` spans two columns; `m` and `s` one, `s` drawn as little more than a title and its output. */
export type WidgetSize = "l" | "m" | "s";

export interface BoardWidget {
  agent: string;
  name: string;
  role: string;
  color: string;
  attention: Attention;
  size: WidgetSize;
  /** what the agent was last asked */
  prompt: string;
  /** one line: the step it is on, what it is waiting for, or that it finished */
  headline: string;
  /** a secondary line: its latest thought, or the step's counts */
  detail: string;
  /** the step it is on (or ended on) */
  stage: Stage | null;
  /** the oldest request waiting on you */
  control: Control | null;
  /** how many requests are waiting on you */
  waiting: number;
  /** its latest presented visual, the output graphic */
  visual: Extract<StageItem, { type: "visual" }> | null;
  /** key figures from its latest turn, when it has no visual */
  figures: Extract<StageItem, { type: "figure" }>[];
  /** its latest answer, markers stripped */
  answer: string;
  error: string | null;
  turns: number;
  /** when the widget's state last changed: the request, the answer, or the current step */
  since: number;
}

export interface BoardAgent {
  profile: AgentProfile;
  state: RunState;
}

const RANK: Record<Attention, number> = { input: 0, review: 1, active: 2, idle: 3, empty: 4 };
const SIZE: Record<Attention, WidgetSize> = { input: "l", review: "l", active: "m", idle: "s", empty: "s" };
const FIGURES = 3;

/**
 * One widget per agent, most urgent first and, within the same urgency, most recent first.
 * `seen` is the time you last looked at each agent; an answer newer than that is waiting for review.
 */
export function buildBoard(agents: BoardAgent[], vt: number, seen: Readonly<Record<string, number>>): BoardWidget[] {
  const widgets = agents.map(({ profile, state }) => widget(profile, state, vt, seen[profile.id] ?? -1));
  const order = new Map(agents.map((a, i) => [a.profile.id, i]));
  return widgets.sort(
    (a, b) =>
      RANK[a.attention] - RANK[b.attention] ||
      (a.attention === "empty" ? 0 : b.since - a.since) ||
      (order.get(a.agent) ?? 0) - (order.get(b.agent) ?? 0),
  );
}

function widget(p: AgentProfile, S: RunState, vt: number, seen: number): BoardWidget {
  const sc = buildStages(S, vt);
  const stage = sc.current ? (sc.byId.get(sc.current) ?? null) : null;
  const pending = [...S.controls.values()].filter((c) => c.status === "pending").sort((a, b) => a.t - b.t);
  const control = pending[0] ?? null;
  const lastAnswer = S.chat.findLast((m) => m.kind === "answer");
  const answerT = lastAnswer?.t ?? -1;
  const status = S.session?.status;
  // a live agent reports its status; a recording is working until its turn ends
  const working = status ? status === "running" || status === "starting" : S.turns > 0 && S.phase !== "done";

  const attention: Attention = control
    ? "input"
    : S.turns === 0
      ? "empty"
      : working
        ? "active"
        : (answerT >= 0 || S.error) && Math.max(answerT, S.endedAt ?? -1) > seen
          ? "review"
          : "idle";

  const shown = S.visuals.at(-1);
  const visual = shown
    ? ({ type: "visual", id: shown.id, visual: shown.visual, trace: visualTrace(S, shown), rev: shown.rev } as const)
    : null;
  const figures = visual
    ? []
    : S.figures
        .filter((f) => f.turn === S.turns)
        .slice(-FIGURES)
        .map((f) => ({
          type: "figure" as const,
          id: f.id,
          label: f.label,
          value: f.value,
          trace: figureTrace(S, f),
        }));
  const prompt = S.chat.findLast((m) => m.kind === "user");

  let headline: string;
  let detail = "";
  let since: number;
  if (attention === "input" && control) {
    headline = stage?.kind === "control" ? stage.title : "Waiting for you";
    since = control.t;
  } else if (attention === "active") {
    headline = stage?.title ?? "Getting started";
    detail = stage?.thought || stage?.sub || "";
    since = stage?.t ?? S.startedAt;
  } else if (attention === "empty") {
    headline = "Not asked anything yet";
    since = 0;
  } else {
    headline = S.error ? "Stopped with an error" : "Finished";
    detail = S.error ?? "";
    since = Math.max(answerT, S.endedAt ?? 0);
  }

  return {
    agent: p.id,
    name: p.name,
    role: p.role,
    color: p.color,
    attention,
    size: SIZE[attention],
    prompt: prompt?.kind === "user" ? prompt.text : S.prompt,
    headline,
    detail,
    stage,
    control,
    waiting: pending.length,
    visual,
    figures,
    answer: lastAnswer && "text" in lastAnswer ? stripMarkers(lastAnswer.text) : "",
    error: S.error,
    turns: S.turns,
    since,
  };
}
