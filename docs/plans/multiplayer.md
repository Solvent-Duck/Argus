# Plan: multiplayer (collaborator agents on one shared canvas)

Today a workspace runs several agents in parallel. The canvas and Glance show one agent at a time, the Board shows every agent as a widget, and agents never talk to each other. Multiplayer puts the whole team on one graph, each agent with a cursor you can watch and follow, lets agents ask each other for help, and keeps them from trampling each other's work in the shared folder.

Builds on [agents.md](agents.md) (roster, tagging, per-agent `Timeline`, reserved consult events) and on [agent-sdk.md](agent-sdk.md) P5–P7 (the `argus` MCP server, sub-agent frames, sessions).

## Starting point (as of 2026-10-16)

| Piece | Where | State |
|---|---|---|
| Sub-agent frames, nested to any depth, collapsible | P6, `scene.ts` `FrameInfo` | Done |
| `argus` MCP server with `declare_claim`, `cite_figure`, `list_capabilities`, `save_toolkit` | P5, `bridge/src/mcp/argus-server.ts` | Done |
| Resume and fork of workspaces, LOD rendering, live typing | P7 | Done |
| Board view: one widget per agent, by attention (`input`, `review`, `active`, `idle`, `empty`), `store.seen` | `core/board.ts`, `web/board/` | Done |
| One cursor per scene (`Scene.cursor`), and `Scene.focus`, the active-work rect the canvas frames in Focus mode | `scene.ts` | Committed |
| Per-call token usage (`argus/usage`) | `events.ts` | Committed |
| Research defaults: agents run as researchers, coding and admin tools disallowed (`OFF_TASK_TOOLS`), `Edit`/`Write` still allowed through `canUseTool` | `bridge/runtime/manager.ts` | Committed |

All of it is on `main`. Sub-agent nesting, the original Phase 0, is done. What remains is the collaborator side.

## Two kinds of "other agent"

| | Sub-agent | Collaborator |
|---|---|---|
| What it is | A child of one tool call (`parent_tool_use_id`, recorded as `scope`) | A peer in the roster; every event carries `agent` |
| On the canvas | A frame inside the call card that spawned it (P6) | A **territory** on the shared canvas, with its own **cursor** |
| Who controls it | Its parent agent | You, and other collaborators through consults |

A collaborator's sub-agents nest inside its territory as P6 frames.

## Decisions

| | Choice |
|---|---|
| Views | Four views over one workspace: **Canvas** (one agent), **Team canvas** (new, every agent on one graph), **Glance** (one agent, step by step), **Board** (every agent as a widget). Board stays the passive overview. Team canvas is where you watch agents work together. A Board widget gets *Show on team canvas*. |
| Scene | `buildTeamScene` builds one `Scene` from the per-agent `RunState`s by running each agent's `SceneBuilder` and composing the results. Renderers still never see `RunState`. Nodes get an `agent` owner. The single-agent `Scene` stays byte-identical. |
| Layout | Per-agent **territories** side by side, each being today's band/lane layout with P6 frames. A **commons** strip between them holds the sources that more than one agent read (same canonical URL). |
| Cursors | `Scene.cursor` becomes `Scene.cursors: { actor, x, y, visible, verb, status, focus }[]`, one per agent, derived from each `RunState.cursor`. Seek and replay work for free. The single-agent scene keeps `cursor` as an alias. |
| Following | *Follow* an agent: the camera frames that agent's `focus` rect, the same rect Focus mode uses, and tracks it as it moves (`CameraController`, not React state). Panning releases it. Agents on screen in the team canvas update `store.seen`, so the Board's `review` state clears as you watch. |
| Per-agent visibility | *Solo* (dim the other territories) and *Hide*. Not called "Focus", which already means framing active work. |
| Agent-to-agent | `consult_agent` joins the P5 `argus` MCP server. Blocking: the caller's tool call returns the other agent's reply. The consult events and cards already exist. |
| Shared notes | `post_note` / `read_notes` on the `argus` server: findings agents share without a consult. Not called "board", which is now a view. |
| Shared folder | Agents are researchers, so file conflicts are rare. Sources overlapping matters more. A small file registry denies a stale overwrite. Per-agent worktrees aren't needed for research runs. |
| Humans | One user. Cursors are keyed by `actor` so more humans can join later without a model change. |

## Protocol (`packages/core/src/events.ts`)

All additive; `upgradeEvent` keeps older recordings readable.

- `argus/consult`: add `depth`. `argus/consult_reply`: add `status` (`replied | failed | cancelled | timeout`). The target agent's events for a consult carry `thread` (already reserved).
- `argus/note` `{ id, text, refs? }`, tagged with the posting agent.
- `argus/conflict` `{ file, other, kind: "stale_write" }`, tagged with the agent that was denied.
- No event for cursors. Resume and fork (P7) replay these like any other event. A consult still pending when a workspace resumes is closed as `failed`.

## Core (`packages/core`)

- **`team.ts`**: `TeamSceneBuilder` composes per-agent scenes. It offsets each territory, prefixes node ids with the agent (`analyst:src-3`), merges sources into the commons by canonical URL (the same key `traceRef` uses), and adds consult edges, note nodes and conflict markers. It caches each territory by the agent's `Timeline.rev`, so only agents with new work rebuild. Territory order follows the roster.
- **Cursor verbs** come from the tool registry: "reading nexus.com", "searching …", "waiting for you", "asked Analyst". A cursor goes idle after ~10 s without an event.
- **Spatial index and LOD**: territories and the commons are indexed in world coordinates, so P7's LOD applies unchanged. At low zoom a territory draws as a titled block with its cursor.
- **`WorkspaceTimeline`** tracks consults (`depth`, status) and notes as of `vt`.
- **Board** (`board.ts`): a widget with a consult in flight shows it as the headline ("Asking Analyst …").

## Bridge (`packages/bridge`)

- **Consults** (`mcp/argus-server.ts`, `runtime/workspace.ts`): the tool handler calls `Workspace.consult(from, to, question)`. That sends a turn to the target with `thread: <consult id>` (queued if the target is busy), waits for the turn to end, and returns its answer. Guards:
  - cycle detection (A asks B asks A) and a depth limit of 2;
  - a timeout (default 5 min);
  - a cancel when the caller is interrupted or the target's task is stopped (`stopTask`, P6);
  - at most 3 consults per turn.

  The target's permission prompts reach you as usual.
- **Notes**: `post_note` emits `argus/note`. `read_notes` returns the notes posted since that agent last read them.
- **File registry** (`runtime/files.ts`): fed from `canUseTool` and the post-tool stream for `Read`, `Edit` and `Write`. It denies a write when another agent wrote the file after this agent last read it, with a message written for the agent, and emits `argus/conflict`.
- **Concurrency**: at most 4 runners busy at once (configurable), the rest queued. Per-agent usage comes from `argus/usage`. An optional per-agent token budget stops an agent's turn when it's spent.
- **System prompt**: `identity()` tells each agent about the tools and when to consult instead of duplicating work.
- **Fake runtime**: scripts consults, notes and conflicts so all of the above runs in tests without the real SDK.

## Web (`apps/web`)

- **Team canvas** (a view toggle next to Canvas, Glance and Board): territories with a header chip in the agent's colour and a faint backdrop, the commons with small owner dots on shared sources, and nodes tinted by owner.
- **Cursor layer**: one pointer per agent in its colour, with a name-and-verb label. It hops to its next node with a short eased transform, fades when idle and pulses when waiting on you. Labels show only for the followed or hovered agent at low zoom. Under `prefers-reduced-motion` it snaps.
- **Agent bar**: per agent, *Follow*, *Solo* and *Hide* on the team canvas. Picking an agent on the single-agent canvas works as it does today.
- **Edges and markers**: consult edges, dashed in the caller's colour, run from the consult card to the target's microthread. Note cards sit in the poster's territory. Conflict markers sit on the file card.
- **Chat**: consult microthreads, which render today, link to their place on the team canvas, and back.

## Phases

0. **Land the base.** Done 2026-10-16: Board committed, P5–P7 merged, `npm run ci` and e2e green, on `main`.
1. **Cursors.** Done 2026-10-16: `Scene.cursors` (`core/cursor.ts`), the cursor component with verb, idle fade and waiting pulse, live idle timer. Follow on the single-agent canvas is the existing Focus mode; per-agent Follow comes with the team canvas.
2. **Team canvas.** Done 2026-10-16: `TeamSceneBuilder` (`core/team.ts`), the Team view, territories, the commons (above the territories rather than between them, so it works for any number of agents), Follow/Solo/Hide, Board → team canvas, `seen`. The e2e runs two fake agents through `subagents.jsonl` instead of a separate team fixture; 8 synthetic agents (6.4k nodes) rebuild in about 4 ms.
3. **Live consults.** Done 2026-10-16: `Workspace.consult` and the `consult_agent` tool (offered when a session starts with a team), threaded turns nested in the chat, consult edges, and the fake runtime asking for real (`consult.jsonl`). Deadlock detection follows who waits on whom rather than only direct cycles. Consult edges end at the teammate's answering turn (or its goal card for a first turn), which settles the open question of where the microthread renders.
4. **Notes, safety, budgets.** Done 2026-10-16: `post_note`/`read_notes`, `FileRegistry` through a `preToolUse` check (a PreToolUse hook in the SDK runtime, so it holds in every permission mode), the busy-agent cap with held messages, and per-agent USD budgets checked at the end of each turn (they don't cut a turn short; the SDK reports cost per turn). Notes draw as call cards rather than separate note nodes.
5. **Later.** More than one human (presence, auth, hosted mode); worktree isolation if agents start coding again.

After phase 0, phases 1 → 2 (core and web) and phase 3 (bridge plus the argus server) touch different files, so they can run in parallel.

## Tests

- **Fixture**: `scripts/make-team-fixture.ts`, modelled on `make-subagent-fixture.ts`, builds `fixtures/sessions/team.jsonl`. It contains two researchers with overlapping sources, one consult (with its microthread), one note and one sub-agent frame inside a territory.
- **Core**: territory offsets, commons merging, id prefixing, determinism, `seek(t)` matching playing forward for cursors, consults and notes, and an unchanged single-agent scene against the existing fixtures.
- **Bridge**: consult routing with prefixed ids; cycles, depth, timeout and interrupt; consults pending across a resume; registry denial and recovery; the concurrency cap. All through `fakeRuntime`.
- **E2E** (`--fake`): switch to the team canvas, follow an agent, solo one, open a consult from its edge, go from the Board to the team canvas.
- **Perf**: extend `syntheticSession` to eight agents; the pan frame-time check must not regress.

## Risks

- **Cursor noise with eight agents.** Mitigation: idle fade, label LOD, Solo/Hide.
- **Consult deadlocks.** Mitigation: the guards; a stuck consult shows as a card with *Cancel*.
- **Cost.** Parallel agents and consults multiply spend. Mitigation: the busy-runner cap, per-agent usage and budgets, the consult limit per turn.


## Open questions

- Consults block only, or also a fire-and-forget `message_agent`? This plan builds blocking only.
- Does a consult's microthread render in the target's territory (this plan) or as a frame inside the caller's consult card, like a sub-agent?
- Is the commons always shown on the team canvas, or only while an agent is selected?
