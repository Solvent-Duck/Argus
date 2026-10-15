# Architecture

```
 Agent SDK query()  ◄── streaming input (InputQueue) ◄── POST /api/sessions/:id/messages
        │  SDKMessage stream            ▲ canUseTool / onElicitation
        ▼                               │
 ┌──────────────────────── @argus/bridge ───────────────────────────┐
 │ AgentSession ──stamp _t, seq──► runs/<id>.jsonl                   │
 │    │   PendingControls ──► argus/control_request ◄── POST …/controls/:cid
 │    └► SSE /api/sessions/:id/events (resumes after Last-Event-ID) ─┼──┐
 │ SessionManager ──► SSE /api/events (which session is active)  ────┼─┐│
 │ argus MCP server per agent: present_*, claims, /setup tools       │ ││
 │ StanceScorer (Claude API, structured output) ──► argus/stance     │ ││
 └───────────────────────────────────────────────────────────────────┘ ││
                                                                       ▼▼
 ┌──────────────────────── @argus/web ───────────────────────────────┐
 │ runs.ts (sample / recordings / dropped / live) · api.ts (token)    │
 │   └► player.ts ── Timeline (core) ── RunState                      │
 │                         │ rev                                      │
 │                         ▼                                          │
 │                 buildScene (core) ── Scene                         │
 │        ┌────────────────┼───────────────────┐                      │
 │   Viewport/SceneView   ChatPanel + ControlCard   Strip             │
 └────────────────────────────────────────────────────────────────────┘
```

## The pipeline, in four pure steps

All of it lives in `@argus/core`, which has no DOM dependency and is unit-tested against the recorded sample.

1. **Events** (`events.ts`, `jsonl.ts`). Protocol v2: Agent SDK messages verbatim, plus Argus events (`type: "argus"`) the bridge injects: `header`, `turn`, `session` (status), `control_request` / `control_response` / `control_cancelled`, `stance`, and `usage` (a model call's final output tokens: the bridge turns on the SDK's partial-message stream for this one number and records nothing else from it). Every event carries `_t` (ms since the session started) and `seq` (per-session counter, used for lossless SSE resume and de-duplication). v1 recordings (`type: "canvas"`, from the `claude -p` era) are upgraded on load by `upgradeEvent`. Untimed recordings are spaced evenly.
2. **Adapter** (`state.ts`, `tools.ts`). `apply(state, event)` folds one event into `RunState`. Tool calls go through the **tool registry** (`tools.ts`): one descriptor per built-in tool decides its role (a search with result dots, a source that was read, or a call card), its kind (`compute`, `effect`, `integration`, `skill`, `agent`, `question`, `plan`, `todo`, `resource`, `meta`), its label, a result summary and any extra card data (todo items, questions and answers, plan text, diff stats, the shell command). Results are read from the SDK's structured `tool_use_result` first, falling back to the text. MCP tools and claude.ai connectors get the default integration card; unknown tools a plain one. Every item records its **turn** and **scope** (`main`, or the sub-agent call it ran inside, from `parent_tool_use_id`). Control requests link to the call that asked, so a card shows "waiting for your approval", "denied", or the chosen answer. The adapter mutates in place for speed and keeps the state structured-cloneable; it clips long inputs, because state is cloned for replay checkpoints. Each mutation bumps the owning turn's `bandRev` counter. Derived views (`stanceTally`, `figureTrace`, `visualTrace`) live here too. `traceRef` is the one accuracy check: a source reference is *read*, *computed*, *seen in search but not read*, or *untraced*. Key figures and visuals both go through it. Visuals the agent presents with `mcp__argus__present_*` are validated on the call and shown once it succeeds; revising an id replaces the visual in place.
3. **Scene** (`scene.ts`, `spatial.ts`). Each user turn is a horizontal **band**, stacked top to bottom; single-turn runs have no band header and look as they always did. Lanes line up across bands: gather (searches, then sources read), weigh (claims), inputs (files the user attached), act (call cards) and results (key figures and presented visuals, in arrival order); lanes with nothing in them take no space. A lane splits into another column for every ~560px of stacked cards, up to three, and `balanceColumns` divides its cards into columns of even height in reading order (down, then across), so busy turns grow wider before they grow taller. Columns rebalance as cards arrive; card moves animate. Results stay one linear column. Each lane is as wide as its widest band, so lanes line up. `SceneBuilder` caches each band's nodes by its `bandRev` and position, so unchanged bands keep their node objects and the renderer skips them; only the active band is rebuilt. Card heights come from `callHeight`, and the renderer sets them explicitly so layout and DOM agree. The scene carries a grid `SpatialIndex` for culling and hit tests. Renderers consume `Scene` and never touch `RunState`, so a WebGL or canvas2D renderer can replace the DOM one without touching the adapter.
   - **Focus.** `Scene.focus` is the area of active work: the lane under the agent cursor (all its columns), a window around the cursor within its turn, padded to at least `FOCUS_MIN`. The canvas frames it instead of `bounds` when the user picks Focus.
   - **Tokens.** Usage is reported per model call, so steps get theirs by attribution (`TokenUsage` in `state.ts`): a tool result is credited with what it added to the context, the next call's context growth less the previous call's output, split between the results in between by size (4 characters a token until measured). A thought gets its call's output. Recordings without `argus/usage` keep the estimates and take the run total from each `result`.
4. **Timeline** (`timeline.ts`). A virtual clock over the event list. Seeking backwards restores the nearest checkpoint (a structured clone every 64 events) instead of replaying from zero. `rev` bumps on every state change; that is the only signal the UI subscribes to.

`camera.ts` holds the camera math (zoom-at-point, fit, visible rect, and an interpolation that moves the view centre linearly while zooming geometrically).

## Web app

- **State.** `engine/store.ts` (zustand) holds UI state and the timeline's `rev`/`vt`. The run itself lives in the single `Timeline` in `engine/player.ts`. Per-frame clock ticks only re-render the timeline strip; the scene re-derives only when `rev` changes or a thought bubble expires (`currentScene()` caches by both).
- **Camera.** `canvas/camera.ts` owns input (Figma model: scroll pans, pinch or ⌘-scroll zooms at the pointer, drag or space-drag pans, two-finger touch) and writes the world transform to the DOM directly, so pans and zooms never go through React.
- **Culling.** `SceneView` asks the scene's spatial index for nodes inside the visible rect plus a margin and mounts only those. The visible rect is quantised to 400px tiles, so panning re-renders only when a tile edge is crossed. On the 1.3k-event stress run this keeps about 150 nodes mounted and panning at 60 fps (`e2e/perf.spec.ts`).
- **Glance** (`glance/`, core `stages.ts`). An alternative to the canvas, toggled next to the theme button: the selected agent's run as one step at a time (searching, reading, trade-offs, working, results, answer, or a request waiting on you). `buildStages` derives the steps from `RunState`, ordered by when each kind of work first happened and only ever moving forward; `GlanceView` shows the current one and a rail of dots to look back. It defaults on for small and touch screens; the choice is remembered (`argus.view`). On phones, in either view, the chat is a bottom sheet (`store.sheetOpen`): collapsed to a one-line peek and the composer, opened over the view; `revealControl` opens it before scrolling to a card.
- **Controls** (`chat/ControlCard.tsx`). Each kind has its own card: permission prompts show what the agent wants to do (the command, a diff of the edit, the file it will write, the MCP tool's input) with the server's trust source, why it is asking, and Allow / Always allow / Deny with a reason / Deny and stop; questions show options with descriptions and previews, multi-select, a free-text answer and per-question notes; plans render as Markdown with Approve, Approve with auto-accepted edits, or Keep planning with feedback. On the canvas, the card the agent is blocked on pulses as a gate; clicking it, or the "Claude is waiting for you" banner, scrolls to its card in the chat. The tab title shows a dot while the agent waits.
- **Agents in the chat** (`chat/AgentBar.tsx`, `agents.ts`). The agent bar shows who is in the session, each with live presence and a count of requests waiting on you; picking one addresses it and switches the canvas to its work (each agent has its own run state and scene). The chevron opens the agent's card to edit its name, role, instructions, model, mode, effort and color, save it to the library, or remove it; "+" adds a library agent or a blank one. Before a session starts, the bar edits the draft team the session will start with. The thread is shared: every agent's messages appear in time order, labelled, and sub-agent runs and consults appear as nested threads, collapsed until opened. Recordings with several agents replay the same way, read-only.
- **Composer** (`chat/Composer.tsx`). Starts or continues a session; while the agent works, Enter queues and ⌘↵ sends now. Pickers set the permission mode, model and (for new sessions) effort.
- **Inspector** (`inspector/`). Clicking a card selects it and opens a panel with its facts (turn, scope, timing, permission) and the raw events behind it: the call's input, its result text, the structured output and any control trail. It reads `timeline.events` on selection rather than keeping large payloads in state.
- **Motion.** New nodes grow in from whatever produced them (a search-result dot, the source they cite, or the agent cursor), then slide to their slot via a CSS transform transition. Seeks and loads snap without animation.
- **Highlighting.** Hovering a cited sentence or a card puts its source URLs in the store; nodes, edges and sentences that share a URL light up and everything else dims.

## Bridge

Plain `node:http`, no framework. Node runs the TypeScript directly (type stripping), so source files use `.ts` import specifiers and erasable syntax only (no enums, parameter properties or namespaces).

- **Runtimes** (`runtime/`). `Runtime` is the seam between a session and whatever produces agent messages. `sdk.ts` runs one Agent SDK `query()` per session with streaming input, the `claude_code` system prompt plus a research brief and the claim and visual instructions (`RESEARCH_INSTRUCTIONS`, `CLAIM_INSTRUCTIONS`, `VISUAL_INSTRUCTIONS`), Opus by default, the default output style (the CLI's own is overridden), Claude Code's coding and admin tools disallowed (`OFF_TASK_TOOLS`), a per-agent in-process `argus` MCP server (the `present_*` visual tools, `declare_claim` and `cite_figure`, and the `/setup` tools), `settingSources: ["user", "project", "local"]` so the user's own MCP servers, connectors, skills and plugins load, and the Argus plugin (`/setup`). See [Integrations and `/setup`](#integrations-and-setup). `fake.ts` replays a recording turn by turn and re-asks its recorded controls through the real callbacks, so the whole UI can be exercised without calling Claude (`--fake`).
- **Attachments** (`attachments.ts`). Uploads go to a staging folder (`runs/uploads`) through `POST /api/attachments` (token required; an extension allowlist; images up to 5 MB, PDFs 20 MB, other files 30 MB; names sanitized), so a first message can carry files before its session exists. When the message is sent, each file is copied into the session's work folder under `attachments/`; images and PDFs also go to the model as image and document blocks, and the message text lists every file by path, so the agent reads text and other files with `Read`. Turn events record the files' metadata, path and hash, not their bytes; `GET /api/recordings/:name?embed=1` exports a recording with files under 1 MB embedded. Staged files are served back with `nosniff` and a sandboxing CSP, and only images and PDFs inline.
- **Turns and the queue.** The bridge sends one turn at a time. A message sent while the agent is busy is held (`argus/queued`) and goes out as the next turn when the current one ends (`argus/turn` with `queued`); it can be withdrawn (`argus/dequeued`). "Send now" puts it first and interrupts the current turn. Holding messages in the bridge, rather than handing them to the SDK early, keeps turn boundaries exact in the stream and on the canvas.
- **Settings.** A session starts with the permission mode, model and effort chosen in the composer; mode and model can change mid-session (`setPermissionMode`, `setModel`). Every change is recorded as `argus/settings`. Effort is fixed at start.
- **Workspaces and agents** (`runtime/workspace.ts`, `agent.ts`, `library.ts`). A session is a workspace: a roster of dedicated agents sharing one work folder, one clock, one recording and one event stream. Each agent is its own runtime session (`AgentRunner`), started the first time it is addressed, with its identity, role, instructions and the rest of the team in its system prompt. The workspace tags every event with its agent; control and queue ids carry the agent as a prefix (`analyst.c3`) so answers route back. The roster is emitted as `argus/roster` at start and on every change. Agents come from a library (`~/.argus/agents.json`, seeded with Claude, Researcher, Analyst and Reviewer); a session copies them, can edit its copies, and can save them back. Agent-to-agent consults are reserved in the protocol (`argus/consult`, `argus/consult_reply`, and the `mcp__argus__consult_agent` tool) and rendered, but not yet offered to agents.
- **Sessions** (`runtime/manager.ts`). An `AgentSession` owns the runtime, an `InputQueue` of user turns, the recorder, and the pending controls. It derives a status (`running`, `requires_action`, `idle`, `closed`) and emits it as `argus/session`. The manager keeps one session active; starting a new one closes an idle one and refuses while one is busy.
- **Controls** (`control/`). `canUseTool` and `onElicitation` don't decide anything themselves: they emit a `control_request`, wait for the UI's answer (validated with Zod), and translate it into the SDK's result. `AskUserQuestion` answers become `updatedInput.answers`; plan approval can switch the permission mode; "always allow" sends the SDK's suggestions back as `updatedPermissions`. The first answer wins; an abort or interrupt emits `control_cancelled`.
- **Permissions.** Read-only built-ins are in `allowedTools`, so they run without asking. Everything else reaches `canUseTool` unless the user's own Claude Code permission rules already allow it.
- **Stance scoring** (`stance.ts`) debounces fetched sources and declared claims, then asks a small model (default `claude-haiku-5-5`) for structured stances via `messages.parse` + a Zod schema.
- **HTTP** (`server.ts`). The route table is at the top of the file. It binds to 127.0.0.1 and rejects non-local `Host`/`Origin`/`Sec-Fetch-Site` (DNS rebinding, CSRF). Every write needs JSON plus the per-process token from `GET /api/token`, which only same-origin pages can read. This matters because the UI can approve tool calls.

## Visuals

The agent puts charts and key findings on the canvas by calling `mcp__argus__present_metric`, `_bar`, `_donut` or `_callout`. Everything is data: numbers, labels and an optional `ref` per value. The agent never sends markup or code, because a run can read local files and the UI approves tool calls.

```
tool_use present_bar {…}  ──►  argus MCP server (bridge/src/mcp/argus-server.ts)
   │                              validates with parseVisual, replies "Shown" or "Not shown. Fix: <path: message>"
   ▼
 stream ──► apply (state.ts): parse again, hold in `pendingVisuals`; commit to `visuals` on a non-error tool_result
        ──► buildScene: `visual` node in column E (visualSize), edges from each read source / computation
        ──► web/visuals/VisualNode.tsx: per-kind renderer, drawn from core's geometry
```

- **One schema** (`core/visual.ts`, Zod) drives the tool input, the bridge validation and the adapter. A model API tool needs an object at the top of its input schema, so each kind is its own tool; `visualInputShapes` gives each tool's fields.
- **Geometry** (`core/visual-layout.ts`) is pure: `visualSize`, `visualRows` (title, legend, body, note, footer bands), `barGeometry`, `donutGeometry`, `roundedBarPath`, number formatting. The renderer draws what it returns, so a canvas or export renderer could do the same.
- **A visual appears when its call succeeds**, so a rejected or failed call never reaches the canvas. Reusing an `id` revises in place and bumps `rev`. The sample run replays the same visuals with no server involved, because the canvas draws from the tool call in the stream.
- **Provenance.** `visualTrace` checks each `ref` the way `figureTrace` checks a figure and keeps the weakest. A chart with no `ref` is flagged *untraced*; a callout with none is not, since it is a conclusion rather than data.
- **Look.** Series colours are the validated dataviz palette (`styles/visuals.css`, light and dark), a categorical slot per series or slice in fixed order, so a series keeps its colour. Text wears the app's text tokens. One shared tooltip (`visuals/tip.tsx`, a portal, so it ignores canvas zoom) shows on hover and keyboard focus, and every visual has a screen-reader table of the same numbers.
- **Adding a kind:** add its Zod object to `visualSchema` and its size and geometry to `visual-layout.ts` (with tests); a description in `argus-server.ts`; a renderer in `web/visuals/` and a case in `VisualNode.tsx` and `Table.tsx`. The tool, the allow-list and the adapter pick it up from `VISUAL_KINDS`.

## The agent's nudges

Two additions to its system prompt, both in core:

- `VISUAL_INSTRUCTIONS`: the `present_*` tools exist, use them for the few results the answer rests on (at most five), give every number a `ref`, and still answer in words.
- `CLAIM_INSTRUCTIONS`, the research lens: call `mcp__argus__declare_claim` when it settles on a claim worth weighing sources against (at most four), and `mcp__argus__cite_figure` with a label, value and ref for each key figure the answer rests on (at most six).

Claims and figures arrive as structured tool calls; the adapter turns them into claim and figure nodes and draws no call card for them. Older recordings used `[[axis: …]]` and `[[fig: … | … | …]]` text markers instead; the adapter still reads those and strips them from reader-facing text.

## Integrations and `/setup`

Every MCP tool, claude.ai connector and skill runs with no Argus-side setup and gets the default integration card. A **toolkit** tailors that: declarative entries that tell the tool registry how to draw a tool.

```
/setup ──► Skill argus:setup (packages/bridge/plugin)  ──► mcp__argus__list_capabilities
                                                        ──► mcp__argus__save_toolkit ── canUseTool ── PermissionCard (review)
                                                                    │ approved
                                                                    ▼
                                         ToolkitStore (~/.argus/toolkit.json + ./argus.toolkit.json, watched)
                                                                    │ onChange
                                                                    ▼
                                         argus/toolkit (per agent) ──► apply: S.toolkit, redraw calls on the canvas
```

- **Entries** (`core/toolkit.ts`, Zod): `match` (exact name, `mcp__<server>__*` glob, or `skill:<name>`), `kind` (`integration`, `compute`, `effect`, `resource`, `meta`), `lane` (`gather` draws the call as a citable source; `act`, the default, as a call card), `icon` (one of `TOOLKIT_ICONS`; the web app has a glyph for each), `label` and `summary` templates over `{input.…}` and `{result.…}` paths, `links` (paths that hold URLs or files) and `readOnly`. Entries are data: templates and paths only, nothing is evaluated, and unknown icons, kinds and keys are rejected.
- **Resolution** (`tools.ts`): built-ins first (Skill excepted, so a skill can have an entry), then the toolkit (an exact match beats the longest glob), then the default integration card for `mcp__*`, then a plain call card. MCP results that are JSON text are parsed for templates.
- **Storage** (`bridge/toolkit.ts`). The user toolkit is `~/.argus/toolkit.json` (`ARGUS_TOOLKIT`; under `--fake` one beside the recordings, so a replayed `/setup` never touches it). An optional `argus.toolkit.json` in the working folder (`ARGUS_PROJECT_TOOLKIT`) wins per `match`. Saves merge by `match` (or replace all when asked) and are written atomically. Both files are watched.
- **Streaming.** Each agent's stream gets `argus/toolkit` when its runner starts and whenever the toolkit changes, so a recording replays with the toolkit it was made with. On a new toolkit the adapter re-describes the integration calls already on the canvas (it keeps a clipped copy of their results for this); calls keep their lane.
- **`/setup`.** The Argus plugin (`packages/bridge/plugin`, loaded through the SDK's `plugins` option) brings the `setup` skill, which answers to `/setup` (the SDK lists it as `argus:setup`). The skill tells the agent to list its capabilities, write entries for the tools in `uncovered`, and save them once. `list_capabilities` combines the agent's init message with live `mcpServerStatus()` (tools and annotations), `supportedCommands()` and `supportedAgents()`, the current toolkit and the entry rules. `save_toolkit` is left out of the allow-list, so the user sees a permission card listing each entry as new, changed or unchanged before anything is written.
- **Argus server per agent.** Each agent gets its own `argus` MCP server (`serversFor` in the workspace options), wired to that agent's capabilities and the shared toolkit store (`ArgusHooks`). The fake runtime calls the same hooks for an approved, recorded `save_toolkit`, so `/setup` replays end to end.
- **Capability rail** (`web/canvas/CapabilityRail.tsx`): a chip in the canvas's top-right controls with the server and skill count, a dot when a server needs sign-in or failed, and a count of tools on the default look. It opens a read-only panel: model, mode, effort, context, servers and connectors with status and source, skills, sub-agents, plugins, and "Run /setup" when the agent is idle. Integrations are configured in Claude Code, not here.
- **Elicitations** (`web/chat/ElicitationForm.tsx`). Form mode renders the MCP spec's schema subset (strings with formats and enums, numbers and integers with bounds, booleans, multi-select enum arrays), validates it and answers with the content. URL mode shows the link; opening it accepts, and `system/elicitation_complete` marks it done. The fake runtime re-asks recorded elicitations through `onElicitation` at the point they happened.
- **Composer.** Typing `/` lists slash commands and skills (from the agent's init, with `/setup` first); Tab or Enter completes. A sent message that starts with a command shows it as a chip.
