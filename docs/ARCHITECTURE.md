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

1. **Events** (`events.ts`, `jsonl.ts`). Protocol v2: Agent SDK messages verbatim, plus Argus events (`type: "argus"`) the bridge injects: `header`, `turn`, `session` (status), `control_request` / `control_response` / `control_cancelled`, and `stance`. Every event carries `_t` (ms since the session started) and `seq` (per-session counter, used for lossless SSE resume and de-duplication). v1 recordings (`type: "canvas"`, from the `claude -p` era) are upgraded on load by `upgradeEvent`. Untimed recordings are spaced evenly.
2. **Adapter** (`state.ts`, `tools.ts`). `apply(state, event)` folds one event into `RunState`. Tool calls go through the **tool registry** (`tools.ts`): one descriptor per built-in tool decides its role (a search with result dots, a source that was read, or a call card), its kind (`compute`, `effect`, `integration`, `skill`, `agent`, `question`, `plan`, `todo`, `resource`, `meta`), its label, a result summary and any extra card data (todo items, questions and answers, plan text, diff stats, the shell command). Results are read from the SDK's structured `tool_use_result` first, falling back to the text. MCP tools and claude.ai connectors get the default integration card; unknown tools a plain one. Every item records its **turn** and **scope** (`main`, or the sub-agent call it ran inside, from `parent_tool_use_id`). Control requests link to the call that asked, so a card shows "waiting for your approval", "denied", or the chosen answer. The adapter mutates in place for speed and keeps the state structured-cloneable; it clips long inputs, because state is cloned for replay checkpoints. Each mutation bumps the owning turn's `bandRev` counter. Derived views (`stanceTally`, `figureTrace`) live here too. `figureTrace` is the one accuracy check: a key figure is *read*, *computed*, *seen in search but not read*, or *untraced*.
3. **Scene** (`scene.ts`, `spatial.ts`). Each user turn is a horizontal **band**, stacked top to bottom; single-turn runs have no band header and look as they always did. Lanes line up across bands: gather (searches, then sources read), weigh (claims), act (call cards) and results (figures); lanes with nothing in them take no space. A lane splits into another column for every ~560px of stacked cards, up to three, and `balanceColumns` divides its cards into columns of even height in reading order (down, then across), so busy turns grow wider before they grow taller. Columns rebalance as cards arrive; card moves animate. Results stay one linear column. Each lane is as wide as its widest band, so lanes line up. `SceneBuilder` caches each band's nodes by its `bandRev` and position, so unchanged bands keep their node objects and the renderer skips them; only the active band is rebuilt. Card heights come from `callHeight`, and the renderer sets them explicitly so layout and DOM agree. The scene carries a grid `SpatialIndex` for culling and hit tests. Renderers consume `Scene` and never touch `RunState`, so a WebGL or canvas2D renderer can replace the DOM one without touching the adapter.
4. **Timeline** (`timeline.ts`). A virtual clock over the event list. Seeking backwards restores the nearest checkpoint (a structured clone every 64 events) instead of replaying from zero. `rev` bumps on every state change; that is the only signal the UI subscribes to.

`camera.ts` holds the camera math (zoom-at-point, fit, visible rect, and an interpolation that moves the view centre linearly while zooming geometrically).

## Web app

- **State.** `engine/store.ts` (zustand) holds UI state and the timeline's `rev`/`vt`. The run itself lives in the single `Timeline` in `engine/player.ts`. Per-frame clock ticks only re-render the timeline strip; the scene re-derives only when `rev` changes or a thought bubble expires (`currentScene()` caches by both).
- **Camera.** `canvas/camera.ts` owns input (Figma model: scroll pans, pinch or ⌘-scroll zooms at the pointer, drag or space-drag pans, two-finger touch) and writes the world transform to the DOM directly, so pans and zooms never go through React.
- **Culling.** `SceneView` asks the scene's spatial index for nodes inside the visible rect plus a margin and mounts only those. The visible rect is quantised to 400px tiles, so panning re-renders only when a tile edge is crossed. On the 1.3k-event stress run this keeps about 150 nodes mounted and panning at 60 fps (`e2e/perf.spec.ts`).
- **Controls** (`chat/ControlCard.tsx`). Each kind has its own card: permission prompts show what the agent wants to do (the command, a diff of the edit, the file it will write, the MCP tool's input) with the server's trust source, why it is asking, and Allow / Always allow / Deny with a reason / Deny and stop; questions show options with descriptions and previews, multi-select, a free-text answer and per-question notes; plans render as Markdown with Approve, Approve with auto-accepted edits, or Keep planning with feedback. On the canvas, the card the agent is blocked on pulses as a gate; clicking it, or the "Claude is waiting for you" banner, scrolls to its card in the chat. The tab title shows a dot while the agent waits.
- **Composer** (`chat/Composer.tsx`). Starts or continues a session; while the agent works, Enter queues and ⌘↵ sends now. Pickers set the permission mode, model and (for new sessions) effort.
- **Inspector** (`inspector/`). Clicking a card selects it and opens a panel with its facts (turn, scope, timing, permission) and the raw events behind it: the call's input, its result text, the structured output and any control trail. It reads `timeline.events` on selection rather than keeping large payloads in state.
- **Motion.** New nodes grow in from whatever produced them (a search-result dot, the source they cite, or the agent cursor), then slide to their slot via a CSS transform transition. Seeks and loads snap without animation.
- **Highlighting.** Hovering a cited sentence or a card puts its source URLs in the store; nodes, edges and sentences that share a URL light up and everything else dims.

## Bridge

Plain `node:http`, no framework. Node runs the TypeScript directly (type stripping), so source files use `.ts` import specifiers and erasable syntax only (no enums, parameter properties or namespaces).

- **Runtimes** (`runtime/`). `Runtime` is the seam between a session and whatever produces agent messages. `sdk.ts` runs one Agent SDK `query()` per session with streaming input, the `claude_code` system prompt plus the marker instructions, and `settingSources: ["user", "project", "local"]` so the user's own MCP servers, connectors, skills and plugins load. `fake.ts` replays a recording turn by turn and re-asks its recorded controls through the real callbacks, so the whole UI can be exercised without calling Claude (`--fake`).
- **Turns and the queue.** The bridge sends one turn at a time. A message sent while the agent is busy is held (`argus/queued`) and goes out as the next turn when the current one ends (`argus/turn` with `queued`); it can be withdrawn (`argus/dequeued`). "Send now" puts it first and interrupts the current turn. Holding messages in the bridge, rather than handing them to the SDK early, keeps turn boundaries exact in the stream and on the canvas.
- **Settings.** A session starts with the permission mode, model and effort chosen in the composer; mode and model can change mid-session (`setPermissionMode`, `setModel`). Every change is recorded as `argus/settings`. Effort is fixed at start.
- **Sessions** (`runtime/session.ts`, `manager.ts`). An `AgentSession` owns the runtime, an `InputQueue` of user turns, the recorder, and the pending controls. It derives a status (`running`, `requires_action`, `idle`, `closed`) and emits it as `argus/session`. The manager keeps one session active; starting a new one closes an idle one and refuses while one is busy.
- **Controls** (`control/`). `canUseTool` and `onElicitation` don't decide anything themselves: they emit a `control_request`, wait for the UI's answer (validated with Zod), and translate it into the SDK's result. `AskUserQuestion` answers become `updatedInput.answers`; plan approval can switch the permission mode; "always allow" sends the SDK's suggestions back as `updatedPermissions`. The first answer wins; an abort or interrupt emits `control_cancelled`.
- **Permissions.** Read-only built-ins are in `allowedTools`, so they run without asking. Everything else reaches `canUseTool` unless the user's own Claude Code permission rules already allow it.
- **Stance scoring** (`stance.ts`) debounces fetched sources and declared claims, then asks a small model (default `claude-haiku-5-5`) for structured stances via `messages.parse` + a Zod schema.
- **HTTP** (`server.ts`). The route table is at the top of the file. It binds to 127.0.0.1 and rejects non-local `Host`/`Origin`/`Sec-Fetch-Site` (DNS rebinding, CSRF). Every write needs JSON plus the per-process token from `GET /api/token`, which only same-origin pages can read. This matters because the UI can approve tool calls.

## The two markers

The only nudge the agent gets, appended to its system prompt (`MARKER_INSTRUCTIONS` in core):

- `[[axis: <claim>]]` when it settles on a claim worth weighing sources against (at most four);
- `[[fig: <label> | <value> | <source url or tool:<id>>]]` after a paragraph in the final answer that uses a key figure (at most six).

The canvas strips both from reader-facing text.
