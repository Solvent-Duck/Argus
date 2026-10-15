# Plan: Glance view (minimal, one step at a time)

The canvas shows the whole run at once and lets you follow the logic: which search led to which source, which source backs which claim. That is a lot for someone who only wants to know what the agent is doing and what it found, and too much for a phone. Glance shows the same run as a sequence of full-screen steps, one at a time: *Searching 18 sources* → *Reading 16 sources* → *Weighing trade-offs* → *Results*. Each step replaces the last. It gives context, not provenance.

Same events, same `RunState`, same timeline. Only the derived view and the renderer are new.

## Decisions

| | Choice |
|---|---|
| Where it lives | A second view over the same run, toggled in the canvas controls. Defaults on at `max-width: 820px` or `pointer: coarse`; the choice is remembered. |
| What drives it | A new pure `buildStages(S, vt)` in core returning a `StageScene`, alongside `buildScene`. The Glance renderer consumes `StageScene` and never `RunState`, like the canvas. |
| Step order | Per turn, in the order each kind of work first happened; inputs always first, the answer always last. Empty steps are skipped. (A fixed lane order broke on runs that start with, say, a todo list and then search.) |
| Non-linear runs | Steps only move forward. If the agent searches again while reading, the Read step stays current and shows a small aside ("+2 searches"); the counts on the earlier step still update. This keeps the view from flickering back and forth. Bookkeeping calls (`meta`, and question/plan cards, which appear as control steps instead) never open a step. |
| Copy | Present tense while active, past tense when done: *Searching 18 sources* → *Searched 18 sources*. |
| History | A row of step dots at the top. Tap a past dot to look back; a "Live" pill snaps back to the current step. Earlier turns collapse to one row each ("Turn 1 · 5 steps"). |
| Controls | A permission prompt, question or plan approval takes over the screen as its own step, reusing `ControlCard`. |

## Steps

| Step | Active when | Shows |
|---|---|---|
| Inputs | the turn has attachments | file chips with names and sizes |
| Search | a search is pending | "Searching N sources" (N = search results so far), the current query, result domains appearing as favicon chips |
| Read | a source is being read | "Reading N sources", domains stacking in, the latest source title, the agent's latest thought line |
| Weigh | a claim (`[[axis:]]`) is declared | "Weighing trade-offs": each claim with its support/against tally as a small bar |
| Act | a call card runs (edit, bash, MCP, skill, sub-agent) | "Working": a few lines grouped by kind ("Edited 3 files", "Ran 2 commands", "Used Linear") with the current one live |
| Results | a visual or key figure appears | presented visuals with the existing renderers, one per screen-width card, swipeable; key figures as metric tiles |
| Answer | the turn ends | the final answer (markers stripped), with the results above it |

Every step header carries elapsed time and, when known, tokens. A thin indeterminate bar shows while the step is live.

## Model (core)

`packages/core/src/stages.ts`:

```ts
type StageKind = "inputs" | "search" | "read" | "weigh" | "act" | "results" | "answer" | "control";
interface Stage {
  id: string;            // `${turn}:${kind}`
  turn: number;
  kind: StageKind;
  status: "active" | "done" | "waiting";
  title: string;         // "Reading 16 sources"
  t: number; doneT: number | null;
  items: StageItem[];    // chips, claims, call groups, visual ids, figures; capped per kind
  aside?: string;        // "+2 more searches"
  thought?: string;
}
interface StageScene { stages: Stage[]; current: string; turns: { turn: number; prompt: string; stageIds: string[] }[] }
```

- `buildStages` walks the turn's queries, sources, axes, work, visuals and figures by `t`, assigns each to its lane's step, and advances the current step to the furthest lane that has started (monotonic). A step is done when a later step has started and its own items have settled, or when the turn ends.
- It reads `stanceTally`, `visualTrace` and the tool registry's kinds and summaries; nothing new in the adapter.
- Cache per turn by `bandRev`, as `SceneBuilder` does, so only the active turn rebuilds.
- Tests in `packages/core/test/stages.test.ts` against `fixtures/runs` and `fixtures/sessions/question-multiturn.jsonl`: step order, counts, monotonic current step under interleaved search/read, control steps, multi-turn grouping, and seeking backwards giving the same result as playing forward.

## Web

- `apps/web/src/glance/`: `GlanceView.tsx` (the current step, centered), `StageCard.tsx` (one renderer per kind), `StageRail.tsx` (dots + Live pill). Crossfade and slide between steps with CSS; snap without animation on seek and under `prefers-reduced-motion`.
- `store.ts`: `view: "canvas" | "glance"`, `glancePinned: string | null` (a past step being looked at). `App.tsx` mounts `GlanceView` or `Viewport`.
- Reuse `VisualNode` renderers and `ControlCard` as they are. Visuals size to the card width rather than `visualSize`.
- Mobile layout: chat becomes a bottom sheet over Glance (collapsed to the composer plus the last message); the timeline strip shrinks to a scrubber.
- Agents: Glance follows the selected agent, like the canvas.
- Tapping a step item in Glance on desktop opens the canvas focused on that node (a way to dig in when you want the logic).

## Status

Done: core `buildStages` with tests; the Canvas/Glance toggle (remembered, Glance by default on small or touch screens); every step kind, including answering a question or permission from the control step; the step rail with look-back (click, ←/→, swipe) and Latest/Live; the phone layout: the view fills the screen and the chat is a bottom sheet (collapsed to a one-line peek and the composer; tap the peek, the handle or drag up to open; Escape, the backdrop or drag down to close; opening a waiting request from the canvas opens it too); e2e in `apps/web/e2e/glance.spec.ts`.

Also done: on phones, a step's visuals are a row you swipe through (one per screen width, with dots and a count; swiping them never changes the step).

While playing, a live step stays on screen for at least one second (`MIN_STEP_MS`); seeks and loads switch at once.

Not yet: opening the canvas focused on a step's item.

## Phases

1. Core: `stages.ts`, its types exported from `index.ts`, tests.
2. Web: the view toggle, `GlanceView` with Search, Read and Answer steps, replay and live.
3. Weigh, Act, Results and Control steps; the step rail and look-back.
4. Mobile layout: chat bottom sheet, compact strip, touch swipe between steps and between visuals.
5. e2e: a mobile-viewport spec on `--fake` that watches the steps advance through the multi-turn fixture and answers a control from Glance; screenshots in light and dark.

## Open questions

- Name: "Glance" is a placeholder (alternatives: Story, Focus, Simple).
- Should Glance count search results ("18 sources") or queries ("6 searches")? The plan uses results, as in your example.
