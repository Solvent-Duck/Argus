# Plan: fleet (every agent, from any provider, wherever it was started)

Today Argus shows the agents it starts itself, in one session at a time, and those agents are Claude. The fleet plan makes it the place to watch a whole software factory: many sessions at once, from Claude Code, Codex, Gemini CLI and Cursor, whether they were launched in Argus or in a terminal, grouped by repo, branch and task, with swarms drawn as trees.

Builds on [multiplayer.md](multiplayer.md) (roster, territories, Board, cursors) and [agent-sdk.md](agent-sdk.md) (the `Runtime` seam, sessions, sub-agent frames).

## Starting point (as of 2026-12-21)

| Piece | Where | State |
|---|---|---|
| Several agents in one workspace, team canvas, Board by attention, sub-agent frames, cursors | `core/team.ts`, `core/board.ts`, `scene.ts` | Done |
| `Runtime` seam between a session and what produces its events | `bridge/runtime/types.ts` | Done, but `"sdk" \| "fake"` only and typed on the Claude Agent SDK |
| Wire format | `core/events.ts` | Claude Agent SDK messages verbatim plus `argus/*` events |
| Cards chosen by tool | `core/tools.ts` | Keyed on Claude Code's tool names |
| Live sessions | `bridge/runtime/manager.ts` | One active session; at most 4 busy agents |
| Team layout | `core/team.ts` | One flat row of territories, every one at full detail |
| Repo, branch, task, or which agent spawned which | | Not in the state at all |
| Agent defaults | `bridge/runtime/sdk.ts` | Researchers: coding and admin tools off (`OFF_TASK_TOOLS`) |

## Two ways an agent reaches Argus

| | Started in Argus | Started anywhere else |
|---|---|---|
| Mechanism | **ACP** (Agent Client Protocol): the bridge launches the agent and speaks JSON-RPC over stdio | **Hooks**: the provider runs `argus hook` on session start, tool calls and stop |
| Provider support | Gemini CLI and Cursor CLI (`agent acp`) natively; Claude Code and Codex through adapters | Claude Code, Codex, Gemini CLI and Cursor all have command hooks |
| What Argus gets | Everything, with control: prompts, permission requests, stop | Watch-only: prompts, tool calls and results, status, working folder |
| Per-provider work | The command that starts it | A mapping table from its hook events to Argus events |

Both paths end in the same place: protocol v2 events in a recording, so the adapter, scene, Board and replay work unchanged. The Claude Agent SDK runtime stays as it is.

## Decisions

| | Choice |
|---|---|
| Neutral format | Protocol v2 stays the one format. Other providers are translated into it; `state.ts` is not rewritten. A v2 `tool_use` gains an optional `kind` hint (`read`, `edit`, `execute`, `search`, `fetch`, `think`, `other`) that the tool registry uses when it doesn't know the name. ACP tool calls carry this kind already; hook mappings set it per tool. |
| Hook transport | A file inbox, not HTTP. `argus hook <provider>` appends one line per event to `~/.argus/inbox/<provider>.jsonl` and exits 0. The bridge tails the inbox. No token, nothing to block the agent, and events written while the bridge is down are read when it starts. HTTP ingest comes later, for agents on other machines. |
| Hook payloads | The hook command does no translation: it wraps the provider's own payload with the provider name, a timestamp and `ARGUS_TASK` / `ARGUS_PARENT` from its environment. Mapping happens in core (`ingest/<provider>.ts`), pure and tested against recorded payloads, so a provider's change is fixed without reinstalling hooks. |
| Sessions | Each external session is its own recording in the runs folder, like an Argus session, with `runtime: "hook"`. External sessions are passive (no runtime, no input queue), so any number can be live. The one-active-session rule keeps applying to sessions Argus hosts until phase 3. |
| Identity | The header gains `provider`, `origin` (`argus` or `external`), `cwd`, `repo`, `branch`, `task` and `parent`. `repo` is the git common dir of `cwd`, so worktrees of one repo group together; `branch` is read when the session is first seen and again at each stop. |
| Scale | The fleet is drawn from summaries, not timelines. `SessionSummary` gains the identity fields, status, the cursor verb and attention; the bridge keeps them current and streams changes on `/api/events`. The web loads a session's events only when it is opened. |
| Fleet view | A new home above the Board. Phase 1 is a grouped Board: repo, then branch, then one tile per session, ordered by attention. Phase 4 puts the same groups on the canvas as nested frames with swarms as trees, and an opened tile becomes its territory. Renderers still consume `Scene`. |
| Swarm trees | An edge from `parent` to child. Inside one provider it comes from that provider's sub-agent events; across launches it comes from `ARGUS_PARENT` where the provider lets a hook set it (Claude Code, Cursor) and from the process tree otherwise (Codex, Antigravity, anything else); for agents Argus starts, the workspace sets it. |
| Control of external sessions | None. Argus cannot type into another terminal. Hooks can refuse a tool call, so approval gates are possible later and are not in this plan. |
| Coding agents | Fleet sessions are coding runs, so they draw with the act lane leading (commands, edits with diff stats, tests). Hosted agents keep the research defaults unless a profile turns coding tools on. |

## Protocol (`packages/core/src/events.ts`)

All additive; `upgradeEvent` keeps older recordings readable.

- `argus/header`: add `provider`, `origin`, `cwd`, `repo`, `branch`, `task`, `parent`. `runtime` gains `"hook"` and `"acp"`.
- `argus/meta`: add `branch`, so a branch change mid-session is recorded.
- `ToolUseBlock`: add optional `kind`.
- `SessionSummary`: add the identity fields, `verb` and `attention`.

## Core (`packages/core`)

- **`ingest/`**: one module per provider, `(payload) => AgentEvent[]`. A session start becomes a header and `system/init`; a prompt becomes `argus/turn`; a tool call and its result become `assistant` and `user` messages with `tool_use` and `tool_result` blocks; a stop becomes `argus/session` idle. Each has a table from the provider's tool names to a `kind` and, where one exists, the Claude tool it draws like.
- **`tools.ts`**: after built-ins and the toolkit, resolve by `kind` before falling back to the plain card.
- **`fleet.ts`**: `buildFleet(summaries)` groups sessions into repo → branch → task and orders each group by attention, as `buildBoard` does for agents. Phase 4 adds `FleetSceneBuilder`, which lays the groups out as frames and reuses `TeamSceneBuilder` for opened sessions.

## Bridge (`packages/bridge`)

- **`argus hook`** (`src/hook.ts`, a `bin`): read stdin, append one line, exit 0. It must never fail or slow the agent.
- **`argus hooks install <provider>`**: writes the provider's hook config (Claude Code `settings.json`, Codex `hooks.json`, Gemini CLI `settings.json`, Cursor `hooks.json`), showing the change first. `uninstall` removes it.
- **Inbox** (`runtime/inbox.ts`): tails the inbox files, maps each line through core, and appends to that session's recording with `_t` and `seq`. A session with no event for a while is marked idle; a stop event closes its turn.
- **Sessions**: `GET /api/sessions` and `/api/events` carry external sessions with the new summary fields.
- **ACP runtime** (`runtime/acp.ts`, phase 3): implements `Runtime` by spawning the agent's ACP command. `session/update` notifications become v2 events; `session/request_permission` becomes a `control_request`. `RuntimeInit` and `SessionOptions` lose their Claude SDK types first. `AgentProfile` gains `provider` and `command`.

## Web (`apps/web`)

- **Fleet** (`fleet/`): the grouped Board, with a provider mark, branch and status on each tile and a count of sessions waiting. Opening a tile loads its recording into the existing canvas, read-only, following live.
- **Filters**: by provider, repo, branch, task and status.
- **Fleet canvas** (phase 4): groups as frames, parent edges, level of detail so a closed session is a tile and a far-away group is a labelled block.

## Phases

1. **Claude Code, watched.** Done 2026-12-21: `hook.ts` and `npm run hooks -- install|uninstall|show claude`, the inbox (`runtime/inbox.ts`), `ingest/claude.ts`, header and summary fields, the grouped Fleet view, e2e through the inbox. Differences from the plan: the Fleet is reached from the Board rather than replacing it as home; the inbox file is per provider and day, deleted once a finished day is read; the hook fixture is written from Claude Code's hook reference, not recorded, so the first real session is still to be checked against it.
2. **Codex, Cursor, Antigravity.** Done 2026-12-21: `ingest/codex.ts`, `cursor.ts` and `antigravity.ts` over shared helpers, `npm run hooks` for each, the `kind` hint and Codex's `apply_patch` card, e2e with two providers in one fleet. Differences from the plan: Gemini CLI was replaced by Antigravity CLI in June 2026, so the mapping is Antigravity's (app, IDE and CLI share `~/.gemini/config/hooks.json`); Cursor's hooks that run before a tool are not installed, because they decide whether the call runs, so its calls appear when they finish and a wait on a permission is not shown; Antigravity has no hook for a permission prompt, a final answer or a session ending. Checked against real sessions on 2026-12-21: Codex (the 0.167 build in the ChatGPT app; the mapping held as written, and its hooks were trusted in the app's Settings → Hooks) and Cursor (`cursor-agent -p`, which reports only `sessionStart`, `postToolUse` and `sessionEnd`, with a shell's result as `{output, exitCode}` and a read's as `{file_path, content_length}`; the mapping and fixture were corrected to that, and a headless run now ends when its session does). Antigravity is not installed on the development machine, so its mapping still rests on the hook reference alone. Sessions that never took a turn are left off the fleet.
3. **Start in Argus, any provider.** Partly done 2026-12-21: the ACP runtime (`runtime/acp.ts`), its translator (`ingest/acp.ts`), providers with Cursor built in and `~/.argus/acp.json` for others, "Runs on" on the agent card, and `ARGUS_HOSTED` so hosted sessions are not also reported by hooks. Checked with a real `cursor-agent acp` session started from Argus: thought, call, permission card, answer. Differences from the plan: the runtime seam kept its types, because the ACP runtime fits behind it unchanged; an agent names a provider and the command lives in the bridge's file, not in the profile. More than one hosted session can be live: a busy one works on in the background when another starts (an idle one is still closed), pages follow only their own session or, with none, the active one, and the Fleet reopens the rest. A session can work in a folder you choose (`cwd` at start, picked in the composer), recorded with its repository and branch so the Fleet groups it there; attachments stay in the session's own folder. Still to do: Argus's tools, instructions, pickers and resume for ACP agents; closing background sessions that have sat idle. A session in a chosen folder gets a coding setup (a short coding brief and Claude Code's coding tools) in place of the research one.
4. **Tasks and trees.** Done 2026-12-21: sessions hang under the one that started them (`parent`), the fleet groups by repository or by task, `fleetScene` lays it out and `FleetCanvas` draws it, with the list as the other look. The hook passes `ARGUS_PARENT` to a session's children by itself for Claude Code (`CLAUDE_ENV_FILE`) and Cursor (the session-start reply), and for sessions Argus hosts. Checked with a real Claude Code session that launched a second one: the second reported the first as its parent and inherited its task. Differences from the plan: a task is a label, not a thing of its own; a tile opens its session rather than expanding into its territory on the fleet canvas; Codex and Antigravity cannot pass the parent on by themselves.
5. **Other machines and cloud.** Partly done 2026-12-21: the ingest listener (`ingest.ts`, `--ingest-port`, a token in `~/.argus/ingest-token`) and the hook's HTTP mode (`ARGUS_URL` and `ARGUS_TOKEN`, or `~/.argus/remote.json`), with the machine, repository and branch on each line. Checked over loopback against the running bridge. Still to do: encryption in transit, which today needs a tunnel or proxy in front; resending what did not get through; and cloud sessions. For those there is now a relay (`packages/relay`, deployed on Railway): agents post to it with a write token, and the bridge collects from it with a read token (`~/.argus/relay.json`), checked end to end from the development machine. A project can carry its own copy of the hook for sandboxes that have nothing else (`npm run hooks -- install claude|cursor --project <folder>`); it reports only when the environment gives it the relay's address and write token. Checked 2026-12-22 with a real Claude Code cloud session, in a cloud environment that allows the relay's host and has the two variables: the session showed on the Fleet with its prompt, calls and result. It is grouped apart from the same repository on the development machine, because a repository is still told by its path.

Phases 1 and 2 are core and bridge plus one new web view; phase 3 touches the runtime seam only, so it can run beside them.

## Tests

- **Fixtures**: recorded hook payloads per provider in `fixtures/hooks/<provider>.jsonl`, scrubbed with `scripts/scrub-recording.ts`.
- **Core**: each ingest module against its fixture (events, kinds, turn boundaries); `buildFleet` grouping and order; older recordings still load.
- **Bridge**: the inbox picking up lines written before it started, two sessions interleaved in one file, a truncated last line.
- **E2E** (`--fake`): the fleet with sessions from two providers, filter, open one, back.
- **Perf**: 70 summaries on the Fleet board; `syntheticSession` extended for the fleet canvas in phase 4.

Nothing in tests starts a real agent or a real hook.

## Not doing

- Launching or steering agents from other providers before phase 3, and steering external sessions at all.
- A neutral rewrite of `state.ts`, a database, auth or hosted mode before phase 5, a WebGL renderer.
- OpenTelemetry ingest: support is uneven across the four and the GenAI conventions are still in development.
- Reading Claude Code's transcript files for the text between tool calls. Hooks give tool calls and prompts; add this if the gaps matter.

## Risks

- **Hook payloads differ and change.** Mitigation: raw payloads in the inbox, mapping in core with fixtures, unknown events kept and ignored.
- **Hooks give less than the SDK.** No thinking, no token usage per call, and answers only where the provider's stop event carries them. Tiles say what a session is doing; costs may be missing.
- **ACP adapters lag their agents.** Mitigation: the Claude SDK runtime stays for Claude; ACP is the path for the rest.
- **Seventy live sessions.** Mitigation: summaries for the fleet, events loaded on open, the existing culling and level of detail.

## Open questions

- What launches the swarms? It decides whether `ARGUS_TASK` / `ARGUS_PARENT` is enough or an orchestrator needs its own ingest.
- Should the relay keep lines on disk or in a database, so a restart loses nothing? Today they wait in memory.
- Should a task become a first-class thing (a title, a goal, a status)? Today it is a label on sessions.
