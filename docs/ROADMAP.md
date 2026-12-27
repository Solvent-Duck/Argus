# Roadmap

"Figma-grade" here means: it stays smooth at any size of run, every element can be selected, inspected, searched and linked to, the camera never fights you, and it looks deliberate at every zoom level.

## M0 · Foundation (this commit)

Parity with the mockup, rebuilt so it can grow.

- [x] Typed monorepo: `@argus/core` (pure), `@argus/bridge` (Node), `@argus/web` (React + Vite)
- [x] Adapter, layout and scene graph separated from rendering; renderer-agnostic `Scene`
- [x] ~~Checkpointed replay timeline~~ (removed: Argus watches agents, it does not play them back)
- [x] Custom camera with Figma input model, animated fit/follow, zoom HUD, keyboard shortcuts
- [x] Viewport culling, DOM-direct camera transforms
- [x] Selection and zoom-to-selection
- [x] Bridge hardening: local-only host/origin checks, JSON-only writes, unique run ids, stop endpoint
- [x] Stance scoring on the Anthropic SDK with structured outputs
- [x] Fake Claude binary for offline live-mode development
- [x] Unit tests (core, bridge, answer parsing), Playwright smoke tests, Biome, CI

## Visual primitives

The agent presents its key results as charts through `present_*` tools; see [ARCHITECTURE.md](ARCHITECTURE.md#visuals).

- [x] Zod schema, validation errors written for the agent, geometry and formatting in core
- [x] `argus` in-process MCP server with one tool per kind: `metric`, `bar` (grouped, stacked, horizontal, vertical, negatives), `donut`, `callout`
- [x] Adapter and scene: visuals appear on a successful call, revise by `id`, Findings column, source edges, provenance check
- [x] Renderers following the dataviz guidance: validated palette in light and dark, hover tooltip with keyboard focus, legend, screen-reader table
- [x] System-prompt nudge, bridge, render, escaping and e2e tests
- [~] More kinds: `line`, `heatmap` (also comparisons: options by criteria) and `table` through `present_view`; `progress`/`share` still to do
- [ ] Visible table view toggle on each visual
- [ ] Show a visual inline in the chat answer, anchored where the agent refers to it
- [ ] Export a visual (and the whole canvas) as SVG/PNG; ties into the M2 export item
- [ ] Level of detail: below ~50% zoom, draw a visual as a titled block
- [ ] Small multiples when a chart needs more than 6 series, and a stricter all-pairs palette check for scatter-like kinds

## Next · Full Agent SDK support

Multi-turn sessions, MCP and connectors, skills, subagents, permission prompts, mid-run questions, plan approval, elicitations and file uploads. Plan: [plans/agent-sdk.md](plans/agent-sdk.md). It pulls several M1 and M2 items forward (incremental scene, spatial index, inspector).

- [x] P1–P4: runtime and protocol, model and layout v2, interactive control, files
- [x] P5: integrations and `/setup`: toolkit schema and registry, `argus` server tools (`declare_claim`, `cite_figure`, `list_capabilities`, `save_toolkit`) replacing the text markers, the Argus plugin's `setup` skill, capability rail, elicitation forms, slash autocomplete
- [~] P6: subagents and background tasks
  - [x] Task model from the SDK's task messages; sub-agent frames, nested and collapsible; background badge; stop from the canvas (`stopTask`); fake-runtime fixture and e2e
  - [ ] Argus-side `agents` definitions (sub-agents from Claude Code settings already load)
  - [ ] Load a sub-agent's history with `getSubagentMessages` (session resume now exists)
- [x] P7: sessions and polish
  - [x] Session list: open, resume where it left off (also after a bridge restart), fork, rename, tag, delete
  - [x] The answer types in live; cost on the canvas header; compaction dividers; rate-limit banner; prompt suggestions; hook ticks; level of detail
  - [ ] Thought text (`thinking.display`), `tool_use_summary` labels for collapsed groups

## Glance view

A minimal, one-step-at-a-time alternative to the canvas for a quick read or a phone. Plan: [plans/glance.md](plans/glance.md).

- [x] Core steps (`buildStages`), toggle, every step kind, look-back rail, phone layout, e2e
- [x] Chat as a bottom sheet on phones (both views)
- [x] Swipe between visuals on phones
- [ ] Open the canvas focused on a step's item

## Multiplayer

Collaborator agents on one shared canvas, each with a cursor; sub-agents as nested frames; live agent-to-agent consults; safe sharing of one work folder. Plan: [plans/multiplayer.md](plans/multiplayer.md).

- [x] Land the base: Board committed, P5–P7 merged; sub-agent frames come with P6
- [x] Agent cursors: per-actor `Scene.cursors` with a verb and status (working, idle, waiting, done), drawn in the agent's colour; follow is the existing Focus mode
- [x] Team canvas: territories, commons, Follow/Solo/Hide, Board → team canvas
- [x] Live consults (`consult_agent`) with deadlock, depth, per-turn, timeout and cancel guards; consult edges on the team canvas
- [x] Shared notes, file registry with stale-write denial, concurrency cap, per-agent budgets

## Fleet

Every agent from any provider, wherever it was started, on one view: grouped by repo, branch and task, with swarms as trees. Agents Argus starts come through ACP; agents started elsewhere report through hooks. Plan: [plans/fleet.md](plans/fleet.md).

- [x] P1: Claude Code, watched: the hook command and `npm run hooks`, the inbox, identity on sessions, the grouped Fleet view (reached from the Board; not yet home)
- [x] P2: Codex, Cursor and Antigravity (which replaced Gemini CLI) hook mappings and installers; cards resolved by tool `kind`
  - [x] Codex and Cursor checked against real sessions (Cursor's mapping corrected to what its CLI really sends)
  - [ ] Check Antigravity against a real session: its fixture is written from the hook reference
- [x] P3: start in Argus, any provider
  - [x] ACP runtime and translator, providers (`~/.argus/acp.json`), "Runs on" on the agent card; checked with a real Cursor agent
  - [x] More than one hosted session live: a busy session works on in the background when another starts, and is reopened from the Fleet
  - [x] A session that works in a folder you choose: `cwd` on session start, recorded with repository and branch, picked in the composer; checked with a real Cursor agent in this repository
  - [x] A coding setup for sessions in a chosen folder: a coding brief and Claude Code's coding tools in place of the research ones; checked with a real Claude agent in this repository
  - [x] For ACP agents: Argus's tools over MCP, profile instructions, model and mode pickers, images, resume. Checked with a real Cursor agent: it drew a chart, and after being closed and resumed remembered its earlier turn
  - [x] Codex (through `codex-acp`) and Antigravity (`agy acp`) built in beside Cursor, each saying how to sign in when nobody is
  - [x] Which agents are where, from the top: a logo for each kind on every repository and session
  - [x] Agents started from a terminal or by another agent: `npm run agents`, and a skill so Claude Code does it when asked
- [x] P4: tasks and parent links; the fleet canvas with swarm trees (checked with a real Claude Code session that launched another)
  - [x] Look into a session without leaving the fleet: a live panel with what was asked, its steps, plan, answer and swarm, and Open, Stop and End. "End N idle" ends sessions that finished in the background
  - [ ] Open a session's full canvas inside the fleet canvas
  - [x] Parent links for children of Codex and Antigravity sessions, from the process tree (any provider). Checked with real sessions three deep: Claude Code started Codex, which started Claude Code, and each hung under the one that started it. A child of a sandboxed Codex session cannot report at all (no network, no writes to `~/.argus`). Not yet checked with Antigravity
- [~] P5: other machines and cloud
  - [x] HTTP ingest: a token-protected listener (`--ingest-port`) and the hook's HTTP mode, with the machine, repository and branch on each line
  - [x] Reports outlive an outage: the hook keeps what did not get through and sends it with the next report that does; the relay keeps lines on disk when given a folder (`ARGUS_RELAY_DATA`), which the deployed one is: a Railway volume at `/data`, checked across a restart (2026-12-22)
  - [x] Local only unless a repository is named (`npm run share`): the hook checks the list before anything is sent, the relay is not contacted without one, the Fleet says which it is, and the page's fonts are bundled
  - [ ] Hold back what a shell command prints from a repository that is not named (today: only files a tool names)
  - [ ] Encryption for the bridge's own listener (today: the relay, which is behind HTTPS, or a tunnel)
  - [x] A relay the cloud can reach (`packages/relay`, deployed on Railway) that the bridge collects from; checked end to end from this machine
  - [x] Hooks a cloud sandbox can run: `npm run hooks -- install claude|cursor --project <folder>` writes a plain-JavaScript copy of the hook and the project's hook settings; checked as a sandbox would run it, through the relay
  - [x] Checked with a real Claude Code cloud session (2026-12-22): its prompt, tool calls and result reached the Fleet through the relay. The cloud environment needs the relay's host allowed in its network settings, and `ARGUS_URL` and `ARGUS_TOKEN` among its variables (and since local only, `ARGUS_SHARE`)
  - [x] One repository's sessions sit together wherever they run: the Fleet groups by `owner/name` from the repository's `origin` remote, and by folder only where there is no remote. Checked with a real cloud session, which joined the local sessions' group
  - [x] A session is titled by the first thing someone said to it: blocks the provider wraps around a prompt (`<system-reminder>` and the like) are left out, and a brief written by another session is titled by its task
  - [ ] Cursor's Cloud Agents API, for sessions whose hooks cannot report

## Deliverables

Every task gets a work product with a visual shape that fills in as the agent works, so the Board reads at a glance instead of as text. The agent composes views in a small grammar (data + intent; core rules pick or check the encoding) plus fixed-look objects; Argus owns every pixel. Plan: [plans/deliverables.md](plans/deliverables.md).

- [x] P0: `begin_task` / `update_task`, steps and verdict, Board regions (bottom line, progress, since you looked), deliverable card on the canvas
- [x] P1: grammar core: view spec, chooser and rules, tile degradation, `present_view`; `metric`/`bar`/`arc` resolve to the existing renderers, new `line`/`area`, `heatmap`, `table`
  - [ ] glyph size (territory headers, low zoom); deliverable in Glance and in the chat answer
- [x] P2: objects: `entity` (chips with a fit score), `finding` (severity with status colour and glyph), `message` (envelope with the ask), keyed list merges, the envelope on a matching send's permission card, "+N findings, M critical" since you looked
  - [ ] the same pattern for other effects with an object behind them (a CRM update shows the entity before and after)
- [x] P3: glance eval on fixtures (`npm run eval:glance`): text only 45%, steps and bottom line 77%, with views 89%; every chart miss was layout (below the fold, or hidden on widgets waiting on you)
  - [x] Board layout from the eval: lead view beside the text on wide widgets and on widgets waiting on you, step list only while there is no view; with views now 100% (chart questions 59% → 100%)
  - [ ] Harder Boards: more agents than fit on screen, several views per deliverable, the timed human version
- [x] P4: `point`, `waterfall`, `funnel`, `timeline`, `facet` (small multiples) through `present_view` (`area` came with P1); `scripts/unmet-report.ts`
- [x] P5: presets as data (research, financials, diligence, sourcing, memo, email): `begin_task`'s `preset` brings an outline and returns suggested views, each checked against the chooser
- [x] P6: toolkit `produces` mappings: integration results become messages, entity lists, findings or views on the Board, written by `/setup`
  - [ ] Re-produce earlier calls when a new toolkit arrives (today only calls that finish after it)
- [x] P7: distiller for text-only turns: a deliverable built from the answer on the Claude Code login, labelled distilled everywhere (`--no-distill`, `--distill-model`)
  - [ ] A per-session switch in the UI (today a bridge flag)
- [x] P8: team presets in `~/.argus/presets.json` and `./argus.presets.json`, written by `/setup` with `save_presets` after review, streamed as `argus/presets`
- [x] First real run (three Opus agents on a company): row refs up to 500 characters (4 of 9 views were lost to long URLs), entity facts up to 80, every canvas tool's schema errors answered as `path: message` instead of the MCP SDK's raw dump, `npm start -- <flags>` reaching the bridge

## The canvas, top to bottom

Argus answers two questions as fast as it can: what is every agent doing, and which one needs me. It is one place at four distances: every repository, one as its git tree, the agents in it, and one agent's trace and sources. Clicking or zooming in goes one level deeper into what is under the pointer; zooming out, Escape or the path goes back up to where you were. It is not literally one canvas, but it has to feel like one: a new view is a level in this or something at a level, never a separate page.

**Everything is clickable.** Whatever is drawn does one of three things when clicked: it opens where it is, it shows itself in full, or it takes you to the next thing. A new kind of card is not done until its row here is true.

| Click | You get |
|---|---|
| A repository, anywhere in its outline | that repository alone, with its branches and commits; what merged long ago is folded into a line that opens |
| The tree itself, or its count of agents | the agents in it, a row each |
| A branch | the agents on it; with nobody on it, its commits and where it merged |
| A commit | its message, files and diff, and from there the session that made it, at that commit |
| "26 waiting" | the one that has waited longest, then the next |
| A session | its canvas, with what it waits for. Whatever has a view of its own goes there, never to a card |
| An agent's sources or a commit in its row | what it read, or the steps behind the commit, in place |
| A step, in a row or a session's summary | that step on its canvas |
| A pull request | its page, or the merge it became |
| A ticket | the canvas of the agent working on it; with none, the ticket itself: what it says, and what it waits for and blocks |
| A ticket being written | the ticket itself, as it is rewritten |
| A file in a repository | its text, as it is rewritten, and the step of the agent that has it |
| What set a turn off | the instructions in full, and the session they came from |
| Sources, a commit box, a folded stretch | what is inside, in place |
| A source | the page or file as the agent read it, and every action and claim that used it |
| A search | its results, each to the source it became or to the page |
| An action | its input and result, and what came before and after it |
| An answer, a figure, a chart | itself in full, and the sources it rests on |
| Changed files | each file's edits |
| What a turn set going | the session, pull request or call behind it |
| A name in the navigator's reply, or where it went | that place again |

- [x] The run canvas follows the table
- [x] **All repositories**: each one a thin outline around its git tree, left to right, with the sessions at the end of their branches; merged work in grey, what needs you in colour
- [x] **One repository**: the same tree with room for its commits, a row for each agent, and what merged long ago folded
- [x] **Agents in the repository view** as rows of sources, commits, what came since and pull request and answer (or why it failed), under the tree; each opens in place
- [x] **Tickets** as a flow beside the agents, from Linear. Clicking one goes to the agent on it; its number opens the ticket
- [x] **Files** agents write, and the documents they read, in their repository's outline and on no branch
- [x] **Follow**: the canvas goes to each document and ticket as an agent turns to it, and shows it being rewritten beside the canvas. Moving about yourself stops it; "Follow" takes it up again
- [ ] Text as it is typed for sessions in a terminal: their hooks report a call only when it is whole, so it is written out from there
- [ ] Tickets from other trackers (GitHub Issues first)
- [x] **Navigator**: a chat that finds what you mean and moves the canvas there, reading the canvas as text. It never acts; "Talk to it" on an agent turns the panel to that agent's chat
- [x] **500 agents in 3 repositories** read at a glance: whoever waits is always drawn, then the busiest branches; the rest fold into a line that counts who is working. What an agent waits for is said where it is drawn
- [x] Step through everyone who waits, the longest first ("N waiting", or N and P), see all each asks for, and answer those Argus runs, without leaving the fleet
- [x] Answer a Claude Code session in a terminal from the fleet: whichever comes first, there or here
- [x] The same for Codex, whose prompt waits for its hook: so the hook waits only while Argus is on screen, and lets go when you type in its terminal. Checked with a real Codex terminal (0.180.0) on a stand-in model
- [x] The same for Claude Code and Codex sessions on other machines, through the listener or the relay. Tested on one machine; the deployed relay has to be updated before it can carry answers
- [ ] The same for cloud sandboxes, whose copy of the hook still only reports: check first what a cloud session does while a hook waits
- [ ] Reach every card by keyboard, in reading order

## M1 · Canvas engine

- [x] **Spatial index** (uniform grid) for culling and hit testing instead of a linear scan
- [x] **Level of detail**: below ~50% zoom draw cards as labelled blocks; below ~20% as coloured pills. Keeps text from turning to noise
- [ ] **Hybrid renderer**: edges and dots on a canvas2D/WebGL layer, cards stay DOM for crisp text and accessibility. Target 60fps at 2k nodes / 5k edges
- [x] **Incremental scene**: unchanged turn bands keep their nodes; only the active band rebuilds
- [~] **Perf harness**: synthetic runs (`syntheticSession`) and a local pan-frame-time check; CI budgets still to do
- [ ] **Minimap** with viewport rectangle and click-to-jump
- [x] **The run canvas as a flow**: trigger, sources beside the action they fed, one action stream, output, and what it set off, linked turn to turn; long turns and finished ones fold; the camera follows at a readable size
- [x] **Sources and commits as boxes**: everything a turn read is one box, and each commit is one holding the actions behind it; both open where they are and close again
- [ ] The team canvas at a readable size: with two agents side by side it is still drawn at about 40%
- [ ] **Edge routing** that avoids cards; bundle parallel stance edges
- [~] **Layout v2**: nested frames for sub-agents (`Task`/`Agent` tool) ✓, multi-turn runs ✓, columns that wrap ✓; branches still to do
- [ ] Self-hosted fonts; snap the camera to device pixels at rest for crisp text

## M2 · Interaction

- [x] **Inspector panel** (first version): selected node's raw events, full extract, fetched page preview, stance per claim with the scorer's reasoning, timing
- [ ] Multi-select, marquee selection, ⌘A
- [ ] **Command palette** (⌘K) and **find** (⌘F) over queries, sources, claims and figures
- [ ] Deep links: run + time + camera + selection in the URL
- [ ] Hover cards for search-result dots; keyboard focus on nodes in reading order (roving tabindex); an outline view for screen readers
- [ ] Export: PNG/SVG of the canvas, Markdown of the answer with its trace
- [ ] Annotations pinned to nodes; frames you can name

## M3 · Data and product

- [ ] Run store on SQLite (`node:sqlite`): index, search, tag, delete runs
- [ ] Compare two runs of the same question side by side
- [x] Move the bridge from spawning the CLI to the Claude Agent SDK (typed messages, permission callbacks, interrupts)
- [ ] Stance scoring: cache by URL + claim, batch, and an eval set to measure label accuracy
- [ ] Multi-session and hosted mode (auth, per-user run storage)

## M4 · Quality

- [ ] Visual regression snapshots of every node state (light and dark)
- [ ] Component workbench for node states
- [ ] Design tokens as their own package

## Known limits carried from the mockup

- Search results are parsed from the text Claude Code returns for `WebSearch` (the `Links: [...]` list), with a URL-scan fallback.
- Layout is tuned for about a dozen searches and twenty sources; bigger runs work but get tall.
- Tallies count only sources the agent read, not every search result.
- Stance labels are a small model's reading; cards show counts and origins so you can check.
- Edge path morphing uses CSS `d` transitions, which Safari does not animate (edges snap there).
