# Plan: deliverables (every task has a visual shape)

The goal: someone glancing at the Board knows what every agent is doing, how far along it is, and what it has found, in seconds and without reading paragraphs. Today a Board widget is mostly text (prompt, headline, the answer's lead), plus the agent's latest `present_*` chart if it made one. Charts come only at the end, only for answers built on numbers, and only in four fixed kinds. A due-diligence run, a sourcing run or an email draft is still a text blob until it finishes, and often after.

This plan gives every task a **deliverable**: a structured work product the agent builds *as it works*, drawn in a visual language the agent composes but we render. Underneath is a balance between letting the model freestyle (which looks terrible in some cases) and scoping every use case by hand (which never ends):

> **Constrain how things look; free what is shown and how it is arranged.**

The agent describes data and intent in a small visual grammar. Deterministic rules in core pick or check the encoding, and the renderer owns every pixel. Templates exist only as optional presets. A new kind of task needs no code.

Builds on the visual primitives (`core/visual.ts`, `visual-layout.ts`, `web/visuals/`), the toolkit (`core/toolkit.ts`), stages (`core/stages.ts`) and the Board (`core/board.ts`).

## Three tiers of control

| Tier | Who decides | What's in it |
|---|---|---|
| **Fixed** | Argus, always | Palette, type, spacing, axes, gridlines, number formatting, the four sizes, level of detail and degradation, interaction, tooltips, screen-reader tables, status colours |
| **Validated choice** | The agent proposes; rules in core check | Mark, which field goes on which channel, sort, aggregation, faceting |
| **Free** | The agent | What to show, which panels, their order and prominence, the bottom line, annotations, emphasis (at most two highlights per panel) |

Today `present_bar` and the other tools put every decision in the fixed tier. The middle tier is what's new. It is where the expressiveness comes from, and it is still bounded.

## Three families

1. **Views**: quantities, drawn with the grammar. Bars, lines, heatmaps, timelines, scatters, funnels, tables. Flexible by design.
2. **Objects**: the things work is about, with fixed schemas and fixed looks: `verdict`, `entity` (a company or person), `finding`, `message`, `checklist`, plus the existing `claim` and `callout`. A red flag or a company card looks the same everywhere, so readers learn it once. Deliberately not flexible.
3. **Composition**: a deliverable is a layout of panels (views and objects) with a bottom line, a progress source and an emphasis budget. The agent decides the story; the layout grid is fixed.

## Views: describe the data, not the chart

Use cases are unbounded, but data shapes aren't. A diligence matrix and a sourcing scorecard have the same shape (two categorical fields, one ordinal); so do a revenue bridge and a funnel (ordered categories, one quantity). The agent sends what it knows (the data and why it matters) and may suggest a mark.

```jsonc
// mcp__argus__present_view
{
  "id": "dd-matrix",
  "deliverable": "acme-dd",            // optional: place it in a deliverable
  "title": "Commercial and regulatory are the open risks",
  "intent": "status",                  // compare | trend | composition | distribution | relationship | flow | status | sequence | rank
  "fields": [
    { "name": "workstream", "type": "nominal" },
    { "name": "dimension",  "type": "nominal" },
    { "name": "rating",     "type": "ordinal", "scale": ["red", "amber", "green"] }
  ],
  "rows": [ { "workstream": "Commercial", "dimension": "Payer mix", "rating": "red", "ref": "https://…" } ],
  "mark": "heatmap",                   // optional; validated against the data
  "encoding": { "x": "dimension", "y": "workstream", "color": "rating" },  // optional
  "emphasis": [ { "where": { "workstream": "Commercial" }, "note": "Medicaid share doubled" } ],
  "note": "As of the Q3 data room",
  "unmet": null                        // optional: what the agent wanted but the grammar can't do
}
```

- **Names follow Vega-Lite** (`mark`, `encoding`, field types), because models already write it fluently. It is a whitelisted subset rendered by Argus, not Vega-Lite itself: Vega-Lite knows nothing about refs, our four sizes, level of detail or live revision, and our renderers draw from core geometry while core stays DOM-free.
- **Field types**: `nominal`, `ordinal` (with an optional ordered `scale`), `quantitative` (with `unit`), `temporal`. Every row may carry a `ref`, which `traceRef` checks like today.
- **Marks** (initial set): `metric`, `bar` (grouped, stacked, either orientation), `line`, `area`, `point` (scatter), `heatmap`, `arc` (donut), `waterfall`, `funnel`, `timeline` (events and ranges), `table` (with in-cell bars and colour). Channels: `x`, `y`, `color`, `size`, `label`, `facet` (small multiples).
- **Limits** keep payloads and drawings sane: at most 500 rows, 8 fields and 2 emphases per view.

### The chooser (`core/grammar/choose.ts`)

`chooseView(spec) → { ok: true, view, warnings } | { ok: false, error }`. It is pure and deterministic, in the style of the research systems Draco and CompassQL:

1. **Candidates**: every mark and encoding compatible with the field types and the intent.
2. **Hard rules reject**, each with a fix the agent can act on. If the requested mark breaks one, the error names the rule and suggests the best valid alternative.
3. **Soft rules score**; the best candidate wins. A valid requested mark is kept unless it scores far below the best, in which case the swap is reported back as a warning.
4. The resolved view (mark, encoding, scales, sort) goes into the stream as the tool's structured result, so replay doesn't depend on the chooser version.

Example rules, all as data with tests:

| | Rule |
|---|---|
| Hard | `line`/`area` need a temporal or ordinal `x` · `arc` takes 3–6 categories of non-negative parts of one whole · stacked bars take no negative values · `heatmap` needs two discrete fields and one value · `waterfall` needs ordered steps that sum · one quantitative field per axis · `color` on a nominal field takes at most 8 values (otherwise facet or fold into "Other") |
| Soft | prefer length over angle or area for comparisons · sort nominal bars by value unless the field is ordinal · more than 5 series loses to small multiples · horizontal bars for long labels · a single number is a `metric`, not a one-bar chart · a status field gets status colours, not the categorical palette |

### Density: degradation instead of the agent's judgement

Every mark defines `degrade(view, size)` in core, with a budget per size (maximum marks, minimum label size, maximum label characters):

| Mark | card / full | tile (Board) | glyph |
|---|---|---|---|
| `heatmap` 12×8 | the full grid with labels | the grid without labels, rows summarised to their worst cell if it doesn't fit | a single cell: the worst value |
| `line` | axes, series, emphasis | sparkline with the last value | a delta arrow |
| `bar` 20 categories | all, sorted | top 5 + "15 more" | the leader's share |
| `table` | all rows | the emphasised rows, then the top rows | a row count |
| `funnel` | every stage with counts | stages as bars | the last stage's count |

The agent never designs for the Board. It says what matters (emphasis, order), and degradation keeps that.

### When the grammar can't say it

There is no raw SVG, HTML or code path, ever: for safety (the UI approves tool calls) and for quality. Instead the agent may fill `unmet` ("wanted a Sankey of fund flows between entities"). The view still renders as the nearest valid form, the Inspector shows the note, and `scripts/unmet-report.ts` counts unmet intents across recordings. That count is the backlog for new marks, driven by real demand rather than guesses.

## Objects

Fixed schemas and fixed looks, each at the four sizes. List objects take items keyed by `id`, so the agent adds and revises without resending.

| Object | Fields (abridged) | Tile |
|---|---|---|
| `verdict` | stance (`go`, `hold`, `no-go`, `n/a`), confidence, one line, refs | coloured pill + line |
| `entity` | kind (company, person, fund, product), name, attributes, a fit score and why, refs | chip with score |
| `finding` | severity (critical → info), area, statement, evidence refs, status (open, mitigated) | severity dot |
| `message` | channel, to, cc, subject, **the ask**, deadline, tone, status (draft, needs approval, sent), body (folded), the previous draft | envelope with the ask |
| `checklist` | items with status (todo, doing, done, blocked), owner, note | progress bar + blocked count |
| `claim`, `callout` | exist today | exist today |

**Messages are also permissions.** Sending is an `effect` and already reaches `canUseTool`. When a `message` object matches the send (recipients and subject), the permission card draws the envelope, with the ask and a diff against the previous draft, instead of the raw MCP input. Approving the send moves it to sent. The same pattern applies to any effect with an object behind it (a CRM update shows the entity before and after).

## Composition: the deliverable

```jsonc
// mcp__argus__begin_task: once, at the start of a turn
{ "id": "acme-dd", "title": "Acme Health diligence", "goal": "Go / no-go for IC on Friday",
  "preset": "diligence",               // optional
  "outline": ["Financial", "Commercial", "Regulatory", "Tech", "Team", "Data-room requests"] }

// mcp__argus__update_task: as things settle
{ "id": "acme-dd", "bottom_line": { "verdict": "hold", "line": "Two red flags in commercial; regulatory pending" },
  "outline": { "Commercial": "done", "Regulatory": "doing" },
  "arrange": { "lead": "dd-matrix", "order": ["dd-findings", "rev-trend"] } }
```

- **Bottom line**: a `verdict`, or a line of at most 120 characters. It is always in the same slot, so nobody has to look for it.
- **Progress**: the outline as a `checklist`. The Board shows the skeleton from the first call, so you can see the work's shape before any results exist.
- **Panels**: views and objects that name the deliverable join it in arrival order. `arrange` picks the lead panel (which gets the tile slot on the Board) and the order. Spans and positions come from the fixed grid.
- **Emphasis budget**: two highlights per panel and one lead per deliverable. Emphasis is how the agent signals importance, so it stays scarce.
- A turn may have several deliverables (a diligence report and the email requesting documents). The Board shows the most recently changed one, with a count of the others.

## Presets, not templates

A preset is data (`core/presets.ts`, and later user files): a suggested outline, the recommended panels as intent + data shape, and the expected bottom-line kind. It is a starting point, never a requirement. A task with no preset works fully.

When `begin_task` names a preset, **the tool result returns the preset's suggestions**, so they cost prompt tokens only when they are used, and the agent can ignore or extend them.

| Preset | Bottom line | Suggested lead | Other panels |
|---|---|---|---|
| `research` | verdict | claims with stance tallies | key metrics, timeline, sources |
| `financials` | metric row | `table` of statement lines with variance colour | `line`/`waterfall`, callouts on variances |
| `diligence` | verdict + red-flag count | `heatmap` of workstream × dimension (status) | findings, data-room checklist |
| `sourcing` | "N qualified of M" | `funnel` | entities by fit, `point` of fit × size |
| `memo` | verdict | sections checklist with each section's lead sentence | metric row, findings as risks |
| `email` | the ask + status | `message` | open questions as callouts |

## How deliverables get filled in

Three sources, most trusted first. Each records its origin, and every surface shows it.

1. **Declared by the agent** (`origin: "agent"`): `begin_task`, `update_task`, `present_view` and `present_<object>` on the `argus` server. All are in `allowedTools`, because they only describe work. Validation follows `parseVisual`: Zod in core, errors written as `path: message`, and a rejected call never reaches the canvas.
2. **Mapped from tool calls** (`origin: "tool"`). Toolkit entries gain an optional `produces`: an object or view plus field templates over `{input.…}` / `{result.…}`. Examples: Gmail `create_draft` → `message`, a Clay company search → `entity` items, a Sheets read → a `table` view. Still declarative: paths and templates only, nothing evaluated. `/setup` proposes these entries.
3. **Distilled from the answer** (`origin: "distilled"`). When a turn ends with no deliverable, a small model (like the stance scorer: `claude-haiku-5-5`, `messages.parse` with the same schemas) builds one from the answer and its cited figures, and the chooser checks it like any other. It is labelled "distilled" everywhere, its numbers keep their refs, and it never states a verdict the answer didn't. It can be turned off per session.

### Backward compatibility

`present_metric`, `_bar`, `_donut` and `_callout` stay as tools and in old recordings. The adapter compiles them to views (and callout to the object), so they draw with the new renderers and older recordings replay unchanged.

### The agent's nudge

`TASK_INSTRUCTIONS` in core replaces `VISUAL_INSTRUCTIONS` once views land. It says:

- Call `begin_task` first, with an outline.
- Describe data and intent; suggest a mark only when you're sure.
- Present results as they settle, not only at the end.
- Keep the bottom line current and spend emphasis on what a reader must not miss.
- Give every number a `ref`.
- Skip a view when a sentence says it as well.
- Use `unmet` instead of forcing a poor fit.

## Where deliverables show

| Surface | What changes |
|---|---|
| **Board** (`board.ts`, `Widget.tsx`) | Fixed regions: header (agent, preset glyph, attention badge), **bottom line**, **lead panel** at tile size, **progress**, and **since you looked** (items newer than `store.seen`, highlighted in place, with "+3 findings, 1 critical"). `BoardWidget` gains `deliverable`, `bottomLine`, `progress` and `delta`; `headline` stays as the fallback. An `active` widget shows its shape filling in instead of the step's text. |
| **Canvas** (`scene.ts`) | A `deliverable` node heads its turn's results lane at card size, panels in order, with edges to the sources its refs name. |
| **Team canvas** (`team.ts`) | The territory header shows the preset glyph and the bottom line beside the cursor verb. |
| **Glance** (`stages.ts`) | The results step leads with the deliverable; earlier steps show the outline's progress. |
| **Chat** | The answer opens with the deliverable at card size. |
| **Inspector** | Full size; each panel's resolved view, the chooser's warnings, `unmet`, every item's trace and the revision history. |

## Protocol (`packages/core/src/events.ts`)

Agent-declared and tool-mapped deliverables come from tool calls in the stream, as visuals do, so recordings replay them without a server. Changes are additive:

- `argus/deliverable` `{ id, origin: "distilled", data }` for distilled deliverables (not tool calls), tagged with the agent.
- `argus/presets` `{ presets }`, emitted with `argus/toolkit` when a runner starts, so a recording replays with its presets.

`upgradeEvent` needs nothing new. Older recordings have no deliverables, and their `present_*` calls compile to views.

## Core (`packages/core`)

- `grammar/spec.ts`: Zod for the view spec (fields, rows, mark, encoding, emphasis, unmet) and `refsOf`.
- `grammar/rules.ts`: hard and soft rules as data. `grammar/choose.ts`: candidates, checks, scoring.
- `grammar/degrade.ts`, `grammar/geometry.ts`: per-mark degradation and geometry at each size, pure and tested (extending what `visual-layout.ts` does for bars and donuts).
- `objects.ts`: object schemas and keyed list merges.
- `deliverable.ts`: `begin`/`update`, arrangement, `bottomLine`, `progress`, `deltaSince(deliverable, t)` (a `rev` per item).
- `presets.ts`: the built-in presets as data, and the schema for user presets.
- `state.ts`: `S.deliverables`, `S.views`, `S.objects`. Each is held as pending until its call succeeds, like `pendingVisuals`, and traced with `traceRef`.
- `board.ts`, `stages.ts`, `scene.ts`, `team.ts`: as in the table above.

## Bridge (`packages/bridge`)

- `argus-server.ts`: the task, view and object tools. `present_view` runs the chooser and returns the resolved view, or the rule-based error.
- `distill.ts`: the distiller, modelled on `stance.ts`, behind a setting.
- `toolkit.ts`: `produces` on entries; `/setup` writes them.
- `presets.ts`: user presets at `~/.argus/presets.json` and `./argus.presets.json`, watched and merged like the toolkit.
- `library.ts`: `AgentProfile.defaultPreset`.

## Web (`apps/web`)

- `web/grammar/`: one renderer per mark, each taking a resolved view and a size and drawing core geometry with the dataviz tokens. Status and severity colours get validated, colour-blind-safe tokens in `visuals.css`, always paired with a shape or label.
- `web/objects/`: one renderer per object.
- `web/deliverable/DeliverableView.tsx`: the panel grid at a given size, used by the Board, the canvas node, Glance, chat and the Inspector.
- Board regions, the delta highlight (a short pulse on arrival, then a steady marker until seen) and the "+N since you looked" chip.
- The envelope in `ControlCard` for sends.

## Status (2026-10-17)

Phases 0, 1 and 2 are built. Where the build differs from the plan above:

- **Replay re-resolves.** The adapter runs the chooser again on the recorded input instead of reading a resolved view from the tool result. The chooser is deterministic, so a replay draws what the agent saw; a later change to the rules redraws old recordings with the new rules.
- **Existing renderers kept.** `metric`, `bar` and `arc` resolve to the existing `present_*` shapes and renderers rather than being rebuilt on the grammar; the view's meta (emphasis, warnings, refs) rides along. `present_metric`, `_bar` and `_donut` are no longer offered to the agent, and still replay.
- **P0 objects.** The outline is the checklist, and the verdict lives in `update_task`'s `bottom_line`; there are no separate `present_checklist` or `present_verdict` tools. `arrange` is just `lead` for now; panels keep arrival order.
- **Sizes.** `card` and `tile` exist (`degradeVisual`); `glyph` and `full` don't yet. Glance and the chat answer don't show the deliverable yet.
- **Objects are visuals.** `entity`, `finding` and `message` live in `objects.ts` and join the `Visual` union, so they reuse the visual pipeline (pending until the call succeeds, `S.visuals`, provenance, tiles, the canvas and Board) rather than a separate `S.objects`. Their tools are plural for lists (`present_entities`, `present_findings`) and singular for `present_message`. Severities are `critical`, `high`, `medium`, `low`, `info`; a fit score is 0–100.
- **The envelope is a snapshot.** A permission whose tool call matches a presented message (every recipient is the message's, at least one `to`, the same subject) carries that message as it stood when asked, so the card shows what was approved even after later revisions. Approval itself doesn't mark it sent; the matched call succeeding does, so a denied or failed send stays a draft. When the call's body differs from the draft, the card warns and shows the difference instead of letting the envelope stand in for other words.
- **Fixture.** `scripts/make-deliverable-fixture.ts` writes `fixtures/sessions/deliverable.jsonl` (a diligence run: line, status heatmap, findings table); `e2e/deliverables.spec.ts` plays it. `scripts/make-sourcing-fixture.ts` writes `fixtures/sessions/sourcing.jsonl` (screened companies revised by id, findings, an intro email drafted twice and sent through a permission prompt); `e2e/objects.spec.ts` plays it.

### Phase 3: the glance eval (2026-10-17)

The harness is built on hand-written fixtures rather than real agent runs: `scripts/glance/`.

- `tasks.ts`: 20 tasks on 5 Boards of 4 agents (diligence, sourcing, research, financials, email), each at one moment: finished, working or waiting on you. Each says what the agent read and said, what it would put in its deliverable, and one fact a reader should get from the Board.
- `build.ts`: two multi-agent recordings per Board, one with deliverables and one text only (the same work), plus 56 multiple-choice questions with answers: who needs you, who is blocked, each recommendation, how far along each agent is, and each agent's fact. Every recording is replayed through core first to check each agent ends where its task says.
- `shoot.ts`: photographs each Board in a fresh browser at 1440×1000 (only what fits on screen counts), at full size and at half size.
- `score.ts`: asks a model each Board's questions from its screenshot, with "Not shown" always an option, and writes `report.md`. It runs through the Agent SDK like the bridge, so it uses your Claude Code login (no API key): about 20 turns with no tools, $0.63 on the first run. `--dry-run` checks the pipeline without the model.

`npm run eval:glance` runs all three; outputs go to `eval-results/glance/` (ignored).

**First run (2026-10-17, `claude-opus-5-5`):**

| | Full size | Half size |
|---|---|---|
| Text only | 59% (33/56) | 59% (33/56) |
| With deliverables | 100% (56/56) | 98% (55/56) |

- Every text-only miss was "Not shown", and all were about agents still working or waiting: their recommendation, progress and findings exist only in the deliverable until they answer. For finished agents the text Board did about as well, since the answer says it.
- Deliverable widgets are taller, so some fall below the fold on a 1000px window, but the bottom line sits at the top of each widget and stayed visible: no question was lost to the fold.
- Half size changed nothing for the text Board: the model reads small text a person skimming would not. So this measures what the Board shows, not how fast it reads.
- At 100% that version could not tell layouts apart, so a third condition and a new kind of question were added.

**Second run (2026-10-17):** a third condition, the deliverable with its steps and bottom line but no views or objects, and 17 chart questions whose answer is only on the agent's lead view (which cell is red, who ranks second, a value read off a line, an email's deadline). `build.ts` checks that no chart answer appears in anything else the agent says. 73 questions, 30 Board versions, $1.12.

| | Full size | Half size |
|---|---|---|
| Text only | 45% (33/73) | 45% (33/73) |
| Steps and bottom line | 77% (56/73) | 77% (56/73) |
| With views | 89% (65/73) | 88% (64/73) |

- The steps and bottom line carry almost all of the state questions (recommendation, progress, blocked, the key fact): 100% on each, against 50-80% for text only.
- Views add what only a chart shows: chart questions go from 0% to 59% (53% at half size).
- All seven chart misses with views were layout, not legibility. Four lead views were below the fold: finished widgets stack a full-width view and a step list, so the third widget in a column starts near the bottom of the window. Three were on agents waiting on you, whose widget hides its lead view. Half size cost one more: an email subject.
- So the layout to change is the Board's, not the charts'.

**Third run, after the Board layout change (2026-10-17):** a wide widget now puts its lead view beside the text instead of below it, a widget waiting on you shows its lead view too, and the step list shows only while an agent is working without a view (otherwise the progress bar says it in one line). The bottom line may run to three lines on the Board. One task (b5's Researcher, 1 of 3 steps done) sat on the line between "just started" and "about halfway"; it now has four steps, and `build.ts` refuses a task within 5 points of a progress boundary. $0.84.

| | Full size | Half size |
|---|---|---|
| Text only | 45% (33/73) | 45% (33/73) |
| Steps and bottom line | 77% (56/73) | 77% (56/73) |
| With views | 100% (73/73) | 99% (72/73) |

- Chart questions with views went from 59% to 100% (94% at half size): every lead view now fits above the fold, and the agents waiting on you show theirs.
- The one miss left is an email subject in small type at half size.
- At 100% the eval is saturated again. Harder Boards would tell layouts apart from here: more agents than fit on one screen, longer outlines, several views per deliverable, and the timed human version.

### Phase 4: the remaining marks (2026-10-17)

- **Marks.** `point` (two numbers, labelled by a field that differs on every row, at most three colour groups), `waterfall` (totals at the ends when the steps bridge them, else a total added; rises and falls in the diverging pair), `funnel` (stages that only narrow, with conversion from each stage to the next), `timeline` (dated events in order with a second line, emphasis ringed) and `facet` (small multiples of a line on one shared scale, sorted by latest value). Each has hard rules, a score per intent, geometry in core, tile degradation where it needs one (a timeline keeps the emphasised and latest six events, small multiples the first six panels), a renderer and a screen-reader table. `area` came with phase 1. A flow intent now has two marks, so the "no mark yet" warning applies only when neither fits.
- **Tuning found on the way.** A line with more than five series now loses to small multiples. A field named in `encoding.facet` is never used as a colour. Grouped bars with most pairs missing lose to the alternatives (the fund-flows example now draws as a from × to heatmap rather than a field of zero bars). A sequence of events is now a timeline rather than a table.
- **Unmet report.** `node scripts/unmet-report.ts [dirs…]` reads recordings (default `runs/` and `fixtures/`), groups every `unmet` note by the shape it asks for (Sankey, map, Gantt, treemap, network, box plot, slope, bubble, radar, bullet, candlestick, Venn, other), and prints counts with what was drawn instead. It is the backlog for new marks.
- **Fixture.** `scripts/make-marks-fixture.ts` writes `fixtures/sessions/marks.jsonl` (one view per new mark and two `unmet` notes); `e2e/marks.spec.ts` plays it.
- Not built from the original list: a `size` channel and a geo map. Both wait for the unmet report to ask for them.

### Phase 5: presets (2026-10-17)

- `core/presets.ts` holds the six presets as data (`presetSchema`, ready for user presets in phase 8): research, financials, diligence, sourcing, memo, email. Each suggests an outline, a bottom line, whether to give a verdict, two to four views or objects with one marked lead, and a tip or two.
- Every suggested view carries a minimal example, and a test runs each through the chooser: the financials bridge must draw as a waterfall, the diligence matrix as a heatmap, the sourcing funnel as a funnel, and so on. A preset can't suggest something the grammar would draw differently.
- `begin_task` takes `preset`. With no outline it uses the preset's; its result appends `presetGuide`, a few lines per panel naming the tool, the intent, example fields and the mark. The prompt only lists the preset names.
- The deliverable records its preset; the canvas card's kicker and the Board widget's title line show its name ("Diligence"). The compact idle widget leaves it out, like the rest of the title line.
- Differences from the plan: no `argus/presets` event, since presets live in code and the guidance an agent saw is in its recording as the tool result; no per-agent default preset on `AgentProfile` yet.

### Phase 6: tool mappings (2026-10-17)

- A toolkit entry's optional `produces` turns an integration call's result into a `message`, an `entities` list, a `findings` list or a `view`. It is data: paths into the call's input and result (and, per list item, `item.…`), templates over them, and fixed choices; the schema refuses any path outside the call.
- `produce` builds the input the agent's own `present_*` tool would take, so produced objects go through the same validation, merging (a fixed list `id` gathers every CRM search into one shortlist) and chooser (a spreadsheet's rows become whatever chart fits). Values cite the call as `tool:<id>`, which provenance counts as computed.
- Practicalities: recipients may be strings or `{email}`/`{address}` objects; a draft without a subject falls back to its ask; tracker priorities (P0, blocker, major, minor…) map onto the five severities; fits given as 0-1 become 0-100; numbers written as text ("1,200", "$42", "8.5%") are read as numbers for quantitative fields; anything else there becomes a gap.
- The produced visual joins the turn's deliverable like any other, and the call card reads "On the Board: <title>" instead of raw JSON when the entry has no summary of its own.
- `/setup` writes `produces` for email, CRM and sourcing, tracker and spreadsheet tools (one example each in the skill), and `list_capabilities` lists the rules.
- Not done: re-running mappings over earlier calls when a toolkit arrives mid-session (the adapter keeps their clipped results, so it is possible); mapping a call into an existing view's rows rather than replacing it.

### Phase 7: the distiller (2026-10-17)

- When a turn ends without a deliverable, the bridge's `Distiller` asks a model to build one from the prompt, the answer, the sources the agent read and the figures it cited, and records it as `argus/deliverable` with `origin: "distilled"`. The adapter validates it with the agent's own parsers and folds it in with every step done.
- It runs through the Agent SDK on the Claude Code login (the same way the glance scorer does), not the raw API, so it works wherever the agents do. Default model `claude-haiku-5-5`, like the stance scorer; `--distill-model` changes it, `--no-distill` or `ARGUS_DISTILL=0` turns it off, and it never runs under `--fake`.
- Guardrails: it skips answers under 200 characters, failed turns, answers to a teammate's consult and turns that declared their own deliverable; the model may say an answer isn't worth a card; a verdict survives only if the answer's own words support it; spelled-out units are shortened so views survive validation; anything the parsers reject is dropped before recording.
- Labels: "distilled" on the canvas card's kicker, a dashed "Distilled" tag on the Board widget (the compact widget too) and an "Origin" row in the Inspector.
- A real call (one Haiku turn) confirmed the CLI accepts the output schema and that the result stays within the answer. That run is what showed the unit problem.
- Differences from the plan: the switch is a bridge flag, not yet per session in the UI.

### Phase 8: team presets (2026-10-17)

- A team's presets live in `~/.argus/presets.json` and `./argus.presets.json` (project wins by id); either can add presets or replace a built-in by id. `parsePresets` holds them to the same rules as the built-ins, including that each view example draws as its mark, so a saved preset can't suggest a chart the grammar would draw differently.
- The bridge's `PresetStore` shares `store.ts` with the toolkit (the old toolkit store became a generic merged-file store). Each agent's stream gets `argus/presets` when it starts and whenever the files change, so the adapter and recordings resolve team presets; their names head the canvas card and the Board widget like the built-ins'.
- `begin_task` checks the preset against the built-ins and the team's (the schema can no longer know the list), refusing an unknown one with every known id. The system prompt names the team's presets when a session starts.
- `/setup` writes presets only when asked, through `save_presets`, which needs the user's approval: its card lists each preset's steps and panels (the lead marked, each panel's mark shown), new, changed or kept, and flags one that replaces a built-in. The fake runtime replays an approved save for real, so `e2e/presets.spec.ts` covers save → stream → use.

All eight phases are built. What's left is in the roadmap's open items: a glyph size, the deliverable in Glance and the chat answer, harder eval Boards with a timed human version, re-producing earlier calls when a toolkit arrives, a per-session distiller switch, and a default preset per agent.

## Phases

Each phase ships on its own and leaves the Board better than before.

0. **Skeleton and Board regions.** `begin_task` / `update_task`, the `checklist` and `verdict` objects, the bottom line, progress and since-you-looked. Every agent shows what it plans and how far along it is, before any new chart exists.
1. **Grammar core.** View spec, chooser and rules, degradation, `present_view`. Rebuild `metric`, `bar` and `arc` on it (old `present_*` compiled), then add `line`, `heatmap` and `table`.
2. **Objects.** `entity`, `finding`, `message`, and the envelope on the send permission card.
3. **Head-to-head eval.** Before investing in presets, run the glance eval on about 20 realistic tasks: grammar alone against grammar + hand-made layouts. The result decides how much presets matter.
4. **Remaining marks.** `point`, `area`, `waterfall`, `funnel`, `timeline`, `facet`; the unmet report.
5. **Presets.** Research, financials, diligence, sourcing, memo, email, as data.
6. **Tool mappings.** `produces` for the email, CRM, sourcing-data and spreadsheet integrations the team already uses.
7. **Distiller** for turns that end without a deliverable.
8. **User presets** in `argus.presets.json`, written by `/setup`.

Phases 0 and 1 touch different files (Board and task tools, against the grammar and renderers), so they can run in parallel. Phase 2 can run alongside phase 1 once the object schema pattern is in.

## Measuring "up to date in seconds"

The point is information transfer, so it gets a number, not just a look.

- **Glance eval** (`scripts/glance-eval.ts`, offline, never in CI or tests because it calls the API). For each fixture, render the Board at a few moments, show a model the screenshot and ask fixed questions with known answers: what is each agent doing, who needs you, what is the verdict, what is the biggest risk, what changed since time T. Score correctness. Run it before and after each phase. A human version (five seconds per Board, then the questions) is the tie-breaker.
- **Chooser quality**: a gallery fixture of about 100 data + intent cases with the expected mark, kept as a core test, so rule changes can't silently regress.
- **Text fallback rate**: the share of widget-seconds where the lead slot shows text. It should fall with each phase.
- **Compliance**: the share of turns with an agent-declared deliverable, from recordings.
- **Unmet intents**: what the grammar can't yet say, ranked by count.

## Tests

- **Core**: spec validation; every hard rule (rejects, with the fix in the error) and the soft-rule ranking on the gallery; degradation and geometry at each size; object merges; `deltaSince`; compiling old `present_*` calls; `seek(t)` matching play-forward; the single-agent scene unchanged for recordings without deliverables.
- **Bridge**: tool errors written for the agent; the resolved view in the tool result; `produces` mapping; the distiller through a stubbed client; presets file merge and watch.
- **Fixtures**: one recording per preset plus a no-preset task, made with `fakeRuntime` scripts (never the real SDK) and scrubbed.
- **E2E** (`--fake`): a Board with one agent per preset; the skeleton appears before results; the delta clears when the agent is opened; the envelope on a send permission; the Inspector shows a chooser warning.
- **Visual regression**: every mark and object at every size, light and dark (ties into M4).

## Risks

- **The grammar is too big for the model to use well.** Mitigation: every field except data and intent is optional; the chooser does the rest; errors teach. Watch compliance and the gallery.
- **The chooser overrides a good choice.** Mitigation: a valid requested mark is kept unless it scores far below the best, and every swap is reported to the agent and shown in the Inspector.
- **Agents call the tools only at the end.** Mitigation: `begin_task` is cheap and comes first; the nudge asks for results as they settle; compliance is measured.
- **Payload size** for large tables. Mitigation: row limits, keyed list updates, and presenting aggregates rather than raw data.
- **Over-visualisation.** Mitigation: "skip a view when a sentence says it as well", and a deliverable can be just a bottom line and a checklist.
- **Distilled shapes look more certain than they are.** Mitigation: the "distilled" label everywhere, no invented verdicts, refs traced.
- **Board churn while agents work.** Mitigation: fixed regions, in-place revision, arrival pulses rate-limited per widget.

## Open questions

- Should the deliverable replace the answer's prose in the chat, or sit above it?
- How strongly should the chooser defer to the agent's requested mark? This plan keeps it unless it scores far below the best; the gallery will show whether that threshold is right.
- Are user presets per person, per project, or shared across a team (which would need M3's hosted mode)?
- Is a map mark (geo fields) worth including early for sourcing by region, or should it wait for the unmet report to ask for it?
