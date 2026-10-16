# Plan: full Agent SDK support

**Goal.** Turn Argus from a viewer of one-shot `claude -p` runs into an interactive agent console built on `@anthropic-ai/claude-agent-sdk`. Every SDK capability should show up on the canvas and be controllable from the UI: multi-turn sessions, MCP servers and claude.ai connectors, skills, slash commands and plugins, subagents and background tasks, permission prompts, mid-run questions, plan approval, MCP elicitations, and file uploads.

Grounded in `@anthropic-ai/claude-agent-sdk@0.3.300` (bundled CLI 2.1.300): its `sdk.d.ts` and `sdk-tools.d.ts`, and the docs under https://code.claude.com/docs/en/agent-sdk/. Anything marked **verify** comes first in its phase as a spike.

---

## 1. Assumptions (change these and the plan changes)

| # | Decision | Default in this plan | Why |
|---|---|---|---|
| D1 | Deployment | **Local, single user.** The bridge stays on 127.0.0.1. | Connectors, skills and settings come from the user's own Claude Code login and `~/.claude`. Hosting is a later, separate project (auth, storage, sandboxing). |
| D2 | Product framing | **General-purpose agent console.** The research view (claims, stance tallies, traced figures) becomes an optional *research lens*. | Most SDK sessions aren't finance research. |
| D3 | Research markers | **Replace `[[axis:]]`/`[[fig:]]` text markers with tools on an in-process Argus MCP server** (`mcp__argus__declare_claim`, `mcp__argus__cite_figure`). | Structured input, no regex, shows in the stream like any other tool call, and the lens can be switched off by not registering the server. |
| D4 | Permission posture | `permissionMode: "default"`. Read-only built-ins auto-allowed via `allowedTools`. Everything else is prompted in the UI through `canUseTool`. | Visible, interactive approvals are a core feature. Users can switch to `acceptEdits`/`auto`/`plan` per session. |
| D5 | CLI fallback | **Drop the `claude -p` spawner.** The SDK ships its own CLI binary. `pathToClaudeCodeExecutable` stays available to point at the user's install. | One runtime path to test. Old recordings still replay because SDK messages are a superset of stream-json. |
| D6 | Integrations (MCP, connectors, skills, plugins) | **Zero-config.** Every integration call renders as one default *integration* node (one icon, server or skill name as its label) and runs with no Argus-side setup. Connectors appear once Claude is signed in with a claude.ai account; Argus adds no special handling. | Works out of the box for whatever the user has. Richer rendering is opt-in through `/setup` (D7). |
| D7 | Tailoring | **`/setup` slash command.** Claude inspects its own capabilities and writes a declarative *toolkit* that tells the visualizer how to draw each tool. | The agent knows its tools better than a hand-maintained table. Re-run when tools change. |

---

## 2. What the SDK gives us (the parts we build on)

**Session.** `query({ prompt: AsyncIterable<SDKUserMessage>, options })` returns a `Query`, which is both an async generator of `SDKMessage` and a control handle. Streaming input is required for: images, sending messages while the agent is working, `interrupt()`, `setPermissionMode()`, `setModel()`.

**Control methods we'll use:**
- `interrupt`, `setPermissionMode`, `setModel`, `stopTask`, `backgroundTasks`, `close`
- `supportedCommands`, `supportedModels`, `supportedAgents`, `getContextUsage`, `accountInfo`
- MCP: `mcpServerStatus`, `setMcpServers`, `toggleMcpServer`, `reconnectMcpServer`, `readMcpResource`
- `reloadSkills`, `reloadPlugins`, `rewindFiles`

**Host callbacks (where the UI has to answer):**

| Callback | Fires for | Reply |
|---|---|---|
| `canUseTool(name, input, {signal, suggestions, decisionReason, blockedPath, mcpServer{name,source}, toolUseID, agentID, requestId, title, description, defaultToNo})` | Any call not settled by hooks, rules or mode. **This includes `AskUserQuestion` and `ExitPlanMode`.** | `{behavior:"allow", updatedInput, updatedPermissions?}` or `{behavior:"deny", message, interrupt?}` |
| `onElicitation(request{serverName, message, mode: form\|url, requestedSchema, url, elicitationId}, {signal, requestId})` | An MCP server asks the user for input or an auth URL | `ElicitResult` (`accept` + content, `decline`, `cancel`) |
| `onUserDialog(request{dialogKind, payload, toolUseID}, …)` | CLI-rendered dialogs | `{behavior:"completed", result}` or `{behavior:"cancelled"}` |

`AskUserQuestion` answers come back through `canUseTool`. Allow with `updatedInput: { questions, answers: { [questionText]: label \| "a, b" }, annotations? }`. There are 1–4 questions, each with 2–4 options (`label`, `description`, `preview?`) and a `multiSelect` flag. It isn't available inside subagents.

**Messages the adapter must understand** (`SDKMessage` has around 40 variants; unknown ones are kept and ignored):

| Area | Messages |
|---|---|
| Core | `assistant` (one per content block; `parent_tool_use_id`, `agent_id`, `error`, `usage_report`) · `user` (`tool_use_result` is the structured tool output, `origin`, `priority`, `isSynthetic`) · `result` (success / error_max_turns / error_during_execution / error_max_budget_usd, cost, usage, `permission_denials`) |
| Capabilities | `system/init` (tools, `mcp_servers[{name,status,source}]`, `slash_commands`, `skills`, `agents`, `plugins`, `plugin_errors`, model, permissionMode, effort) · `system/commands_changed` · `system/plugin_install` |
| Subagents and tasks | `system/task_started` (`task_type`, `parent_task_id`, `spawn_depth`, `is_backgrounded`) · `task_progress` · `task_updated` · `task_notification` · `background_tasks_changed` · `tool_progress` |
| Permissions | `system/permission_denied` · `system/status` (permissionMode changes, compacting) |
| Context | `system/compact_boundary` · `system/thinking_tokens` · `conversation_reset` |
| Hooks (with `includeHookEvents`) | `hook_started` / `hook_progress` / `hook_response` |
| MCP | `system/elicitation_complete` |
| Live UX | `stream_event` (with `includePartialMessages`) · `prompt_suggestion` · `tool_use_summary` · `rate_limit_event` · `auth_status` |
| Files | `system/files_persisted` |

**Structured tool output.** `tool_use_result` replaces text parsing:
- WebSearch: `{query, results[{tool_use_id, content[{title,url}]}], durationSeconds}`
- WebFetch: `{url, code, bytes, result, durationMs}`
- Read: by type (text, image, pdf, parts, notebook)
- Edit and Write: `structuredPatch`
- Bash: `{stdout, stderr, interrupted, backgroundTaskId}`
- Agent: `{status: completed | async_launched | remote_launched}`
- TodoWrite: `{oldTodos, newTodos}`
- TaskCreate, TaskUpdate and TaskList: task records

The types come from `@anthropic-ai/claude-agent-sdk/sdk-tools`.

**MCP.**
- Config types: `stdio`, `sse`, `http`, and in-process `sdk` (`createSdkMcpServer` + `tool()`).
- Tool names follow `mcp__<server>__<tool>`.
- `McpServerStatus.status` is `connected | failed | needs-auth | pending | disabled`. `source` is `sdk | plugin | user | project | local | dynamic | managed | enterprise | claudeai | agent`.
- **claude.ai connectors** load only when the session runs on a claude.ai login (not an API key or OAuth token). They show up with `source: "claudeai"`.
- The SDK runs no OAuth flow for remote servers. A server that needs auth reports `needs-auth`; URL-mode elicitations can carry an auth link.

**Skills.**
- Discovered through `settingSources`, filtered by `skills: string[] | "all"`.
- Invoked as a `Skill` tool_use. **Verify the input keys.**
- `init.skills` lists the user-invocable ones. A `/name` prompt dispatches a skill or command.

**Subagents.**
- Defined in `agents: Record<string, AgentDefinition>` and spawned with the `Agent` tool (`Task` is an alias).
- Everything inside a subagent carries `parent_tool_use_id` (and `agent_id`).
- Nesting goes up to depth 3 by default. Background runs finish with `task_notification`.

**Files.**
- Image blocks in `SDKUserMessage` content are documented.
- **Verify** document/PDF blocks and size limits.
- Fallback: write the file into the session's working folder and reference its path, so the agent's `Read` (which handles pdf/image/notebook) picks it up.

**Sessions.**
- Options: `resume`, `forkSession`, `continue`, `persistSession`, `sessionStore`.
- Helpers: `listSessions`, `getSessionInfo`, `getSessionMessages`, `getSubagentMessages`, `renameSession`, `tagSession`, `forkSession`, `deleteSession`.
- Transcripts live in `~/.claude/projects/<cwd-slug>/<session-id>.jsonl`.

---

## 3. Architecture changes

### 3.1 Bridge runtime: sessions instead of runs

```
packages/bridge/src/
  runtime/
    manager.ts        SessionManager: create / resume / fork / list / close; one live Query per session
    session.ts        AgentSession: owns the Query, input queue, recorder, pending controls, attachments
    input-queue.ts    AsyncIterable<SDKUserMessage> the session pushes turns into (priority now|next|later)
    options.ts        builds SDK Options from Argus config + per-session overrides
    fake.ts           FakeRuntime: same interface, replays a scenario script, pauses at control steps
  control/
    pending.ts        PendingControls: id -> {kind, payload, resolve, signal}; emits control events
    permission.ts     canUseTool -> permission | question | plan_approval requests
    elicitation.ts    onElicitation / onUserDialog -> requests
  mcp/
    argus-server.ts   in-process MCP server: present_metric/bar/donut/callout (shipped), declare_claim, cite_figure (research lens)
    config.ts         merges settingSources + argus.config.json; validates; never takes stdio commands from HTTP without confirmation
  attachments.ts      upload storage, hashing, content-block construction
  recorder.ts         JSONL v2 writer (header, seq, _t)
  routes/             sessions, control, attachments, config, capabilities
```

- `AgentSession.send(text, attachments, {priority})` pushes an `SDKUserMessage` (stamped with `origin: {kind: "human"}`) into the input queue. Sending while busy queues with `next`. "Send now" uses `now`, which interrupts.
- The callbacks don't resolve themselves. They register a pending control, emit an `argus/control_request` event, and await the UI's reply. The SDK's `signal` aborts emit `argus/control_cancelled`. The first responder wins, so two open tabs are safe.
- Options per session: model, effort, permissionMode, `allowedTools`/`disallowedTools`, `mcpServers`, `agents`, `skills`, `settingSources`, `maxTurns`, `maxBudgetUsd`, `includePartialMessages: true`, `includeHookEvents: true`, `agentProgressSummaries: true`, `promptSuggestions: true`, `env: {...process.env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1"}`.
- Stance scoring keeps running beside the session, now keyed off `declare_claim` tool calls instead of regex.

### 3.2 Wire protocol and recordings v2

One stream per session: SDK messages verbatim, plus Argus events under `type: "argus"`. Every line gets `seq` and `_t`. The file starts with a header.

```jsonc
{"type":"argus","subtype":"header","version":2,"session_id":"…","sdk":"0.3.300","created":"…"}
{"type":"argus","subtype":"turn","turn":1,"text":"…","attachments":[{"id":"a1","name":"q3.pdf","mime":"application/pdf","bytes":181233,"sha256":"…"}],"priority":"next","seq":1,"_t":0}
{"type":"system","subtype":"init", …, "seq":2,"_t":140}
{"type":"argus","subtype":"control_request","id":"c7","kind":"question","tool_use_id":"toolu_…","payload":{…},"seq":40,"_t":9100}
{"type":"argus","subtype":"control_response","id":"c7","response":{…},"by":"ui","seq":41,"_t":15320}
{"type":"argus","subtype":"stance", …}
```

- Control kinds: `permission`, `question`, `plan_approval`, `elicitation`, `dialog`.
- Transport stays **SSE + REST**: `GET /api/sessions/:id/events` with `Last-Event-ID` = `seq`, so reconnects are lossless. One-way push plus small POSTs is all we need, and SSE survives proxies and reloads.
- v1 recordings (`type:"canvas"`, no header) load through a compatibility shim in core.

### 3.3 Core model v2

`RunState` becomes `SessionState`:

```
SessionState
  capabilities  model, mode, effort, tools, mcpServers[{name,status,source,tools?}], skills, commands, agents, plugins
  turns[]       Turn { id, prompt, attachments[], startedAt, endedAt, result{cost,usage,stop}, compactedBefore? }
  scopes        Map<scopeId, Scope>  ("main" + one per Agent tool_use id)
                Scope { id, parentScope, agentType, description, status, background, depth, usage, steps[] }
  steps         ToolCall | Thought | Text | Control | Hook | Marker (compaction, permission_denied, rate limit)
  ToolCall      { id, name, input, kind, server?, scope, turn, status, startedAt, progress[], result{text, structured, isError},
                  permission?{requestId, decision, by}, links{urls[], files[]} }
  controls      Map<id, Control{kind, payload, status: pending|answered|cancelled, response}>
  tasks         Map<task_id, Task>     todos / Task* tools
  research      { claims, figures, stances }   (only with the research lens)
```

**Tool registry** (`core/tools/`) replaces the hard-coded `if (name === …)` chain. Each descriptor:

```ts
interface ToolDescriptor {
  match(name: string, ctx: { mcp?: McpToolInfo }): boolean
  kind: NodeKind               // search | read | compute | effect | mcp | skill | agent | question | plan | todo | resource | other
  label(input): string
  summarize(result, structured?): string
  links?(input, structured?): { urls: string[]; files: string[] }
}
```

- Resolution order: **built-ins** (every tool in `sdk-tools.d.ts`) → **toolkit entries** written by `/setup` (§3.7) → **default integration node** for any `mcp__*` or `Skill` call → generic call card for anything else. Nothing gets dropped.
- With no toolkit, an MCP call's only extra hint is its annotations when `mcpServerStatus` exposes them: `readOnlyHint` places it in the Gather lane, `destructiveHint` in Act.
- A compile-time test asserts every `SDKMessage["type"]`/`subtype` we handle exists in the pinned SDK types (core takes `import type` only, so it stays dependency-free at runtime).

### 3.4 Layout v2

Sessions are long and nested, so the four fixed columns don't hold up.

- **Turn bands.** Each user turn is a horizontal band, stacked top to bottom. Lanes inside a band:
  - **Inputs**: the message, attachments, and any slash command or skill chip
  - **Gather**: search, fetch, read, MCP reads, resources
  - **Weigh**: claims, research lens only
  - **Act**: compute, edits, MCP actions, skills
  - **Results**: figures, answer card, cost
- **Subagent frames.** An `Agent` call opens a nested frame anchored to its call node. The frame contains the same lanes, collapses to a summary chip (description, status, tokens, tool uses, duration), and shows a background badge. Frames nest up to the SDK limit.
- **Gates.** Questions, permission prompts, plan approvals and elicitations are inline gate nodes at the point where the agent blocked. They pulse while pending, and once answered they keep the answer and who gave it.
- **Markers.** Compaction draws a divider inside the band. Hook runs are ticks on the call they wrapped. `permission_denied` shows as a red notch.
- **Capability rail.** A pinned overlay, outside the world transform: model, mode, effort, MCP servers and connectors with status dots, a count of tools still using the default look, skills, agents, plugins, context usage.
- This pulls three roadmap M1 items forward: incremental scene, spatial index, and level of detail.

### 3.5 Web app

```
apps/web/src/
  composer/      Composer (attachments, paste, drag-drop), slash-command + skill autocomplete, send / send-now / stop, mode-model-effort pickers
  control/       QuestionCard, PermissionCard, PlanCard, ElicitationForm, DialogFallback   (render in chat and as canvas gates)
  sessions/      SessionList (listSessions + recordings), resume / fork / rename / tag / delete
  settings/      tool allowlist, budgets, model defaults (no MCP management: integrations come from Claude Code)
  inspector/     selected node -> raw SDK messages, structured result, timings, permission trail
  canvas/        frames, gates, lanes, rail
```

- **QuestionCard.** Shows options with descriptions, `preview` content beside the focused option, multi-select, an "Other" free-text field, and per-question notes as `annotations`. Submitting builds the `answers` map.
- **PermissionCard.**
  - Shows: tool and input summary (a diff for Edit/Write from `structuredPatch`), MCP server with a **source trust badge** (`sdk` vs config vs `claudeai`), `decisionReason`, `blockedPath`.
  - Buttons: Allow once · Always allow (sends `suggestions` back as `updatedPermissions`) · Deny with a reason · Deny and stop (`interrupt: true`).
  - Respects `defaultToNo` and `suppressAlwaysAllowRule`.
- **PlanCard.** Shows the plan from `ExitPlanMode` (**verify** the input shape). Approve and switch mode, or keep planning (deny with feedback).
- **ElicitationForm.** Renders the MCP-spec schema subset (string, number, boolean, enum, and their formats) as a form. URL mode opens the link and waits for `elicitation_complete`.

### 3.6 File uploads

- `POST /api/sessions/:id/attachments`: raw body, `x-filename` header, a MIME allowlist and a size cap (start at 30 MB). The file is stored as `<work>/attachments/<id>-<sanitized-name>` with its sha256. The response is the attachment record.
- Content blocks by type:
  - Images (png, jpeg, gif, webp): `image` base64 block.
  - PDF: `document` block if the spike confirms support, otherwise a path reference.
  - Text, code, CSV, JSON and anything else: a path reference in the turn text ("Attached: `attachments/…`"), so the agent reads it with `Read`. This keeps large files out of the prompt.
- Canvas: an attachment node in the band's Inputs lane. Later `Read`/`Grep` calls on that path draw an edge from it.
- Recordings keep attachment metadata and hash by default. An "embed attachments" export inlines files under 1 MB for portable replays.
- Drop targets: dropping on the composer attaches the file; dropping a `.jsonl` on the canvas replays it.

### 3.7 Integrations and `/setup`

**Default: an integration node that just runs.**
- Any MCP tool (including connectors), `Skill` call, or plugin-provided tool renders as one *integration* node: a single default icon, the server or skill name, the tool name, a one-line input summary, and the result text. No configuration, no per-server code.
- Integrations come from wherever Claude Code already gets them: `settingSources: ["user","project","local"]` (`.mcp.json`, `~/.claude.json`, skills, agents, plugins) and claude.ai connectors once Claude is signed in. Argus has no MCP-management UI; the capability rail only lists what's loaded and its status.
- MCP elicitations still need the user (§3.5 ElicitationForm). `needs-auth` servers show their status in the rail.

**`/setup`: Claude fleshes out its own toolkit.**

Typing `/setup` in the composer starts a turn in which Claude inspects everything it can use and writes a *toolkit*: a declarative file that tells the registry how to draw each tool.

1. **Delivery.** Argus ships a local plugin (`packages/bridge/plugin/`), loaded through the SDK's `plugins: [{type: "local", path}]` option. The plugin contains the `setup` skill, so `/setup` dispatches natively and shows on the canvas like any other skill. **Verify** the plugin-command name (plugins may namespace it, e.g. `/argus:setup`); the composer maps `/setup` to whatever the SDK reports in `supportedCommands()`.
2. **Inputs Claude gets.** Two tools on the in-process `argus` MCP server:
   - `list_capabilities`: init data plus `mcpServerStatus()` (with tool lists and annotations), `supportedCommands()`, `supportedAgents()`, and which tools the current toolkit already covers.
   - `save_toolkit(entries)`: validates and saves.
3. **What Claude writes.** For each tool, server or skill, one entry:
   ```jsonc
   {
     "match": "mcp__linear__*",          // exact name or glob
     "kind": "effect",                   // search | read | compute | effect | integration | ...
     "lane": "act",                      // inputs | gather | weigh | act | results
     "icon": "ticket",                   // name from Argus's bundled icon set, else the default
     "label": "Linear · {input.title}",  // template over input fields
     "summary": "{result.identifier} {result.state}",  // template over the structured result or text
     "links": { "urls": ["result.url"], "files": [] },  // JSON paths that hold URLs or file paths
     "readOnly": false
   }
   ```
4. **Safe by construction.**
   - Entries are data only: templates and JSON paths, never code.
   - `save_toolkit` validates them against a Zod schema and rejects unknown icons and kinds.
   - Saving goes through `canUseTool`, so the user sees a PermissionCard with the diff against the current toolkit before anything is written.
5. **Storage.** `~/.argus/toolkit.json` (user) plus an optional `argus.toolkit.json` in the project. Project entries override user ones. Both are hot-reloaded into the registry.
6. **Staying current.** When the rail sees tools no toolkit entry covers (new MCP server, new skill, `commands_changed`), it shows "N tools use the default look · run /setup". `/setup` only proposes entries for uncovered tools unless asked to redo everything.

### 3.8 Live polish that falls out of the stream

- `stream_event` text deltas make the answer type in live.
- `prompt_suggestion` becomes composer chips.
- `rate_limit_event` drives a banner.
- `usage_report` and the result's cost and usage feed a session HUD.
- `tool_use_summary` labels collapsed groups.
- `session_state_changed` (`requires_action`) drives a tab-title badge so a blocked agent gets noticed.

---

## 4. Security

The UI can now approve tool calls and add MCP servers, so the bridge's local-only guards aren't enough on their own.

1. **Session token.** The bridge generates a random token at start and injects it into the served page. Every state-changing route (ask, control responses, uploads, config) requires `x-argus-token`. This adds to the Host/Origin/JSON checks already in place.
2. **No MCP configuration over HTTP.** Integrations come from Claude Code's own settings. The only thing Argus writes is the toolkit, which is declarative, schema-validated, and saved only after the user approves the diff.
3. **Attachments.** Sanitized names, generated ids, no path components, MIME allowlist, size cap, stored only under the session's work folder.
4. **Untrusted text.** MCP server names, tool descriptions, elicitation messages and `origin.name` are rendered as text only (React already escapes). Trust is keyed on `mcpServer.source`, never the name.
5. `bypassPermissions` is not offered in the UI.

---

## 5. Testing strategy

- **Golden fixtures.** A `npm run record` script records a real session to `fixtures/sessions/<capability>.jsonl` and scrubs secrets and paths. One fixture per capability:
  - multi-turn
  - question
  - permission allow and deny
  - plan approval
  - MCP stdio and http
  - connector
  - skill
  - subagent (nested and background)
  - attachment (image, pdf, csv)
  - compaction
  - elicitation
  - `/setup` producing and saving a toolkit
- **Core.** Snapshot `SessionState` and the scene for each fixture. Check layout invariants (no overlaps, frames contain their children, edges resolve).
- **FakeRuntime.** Scenario scripts with `await_control` steps exercise the full control round trip in Vitest and Playwright without spending tokens. `npm run dev:fake` switches to it.
- **Contract test.** A type-level check that the adapter handles every `SDKMessage` variant we claim to support, failing when an SDK upgrade adds or renames one.
- **Toolkit tests.** Schema validation (unknown icons, bad JSON paths, oversized templates rejected), template rendering against fixture results, resolution order (built-in → toolkit → default).
- **Security tests.** Missing or invalid token, cross-origin requests, attachment traversal and size limits.
- **SDK upgrades.** Pin the exact SDK version and upgrade deliberately, re-recording fixtures each time.

---

## 5a. Spike findings (P1, against SDK 0.3.300 / CLI 2.1.300)

| Question | Finding | Consequence |
|---|---|---|
| `Skill` input | `{ skill: "argus:setup" }`. `tool_use_result` is `{ success, commandName }`. The skill body arrives as a synthetic user text message (`isSynthetic: true`). | The registry keys skill nodes on `input.skill`. |
| Plugin command names | Plugin skills are namespaced `<plugin>:<skill>` (`argus:setup`), with the bare name as an alias in `supportedCommands()`. `init.skills` and `init.slash_commands` list the namespaced form. | `/setup` works via the alias; display `argus:setup`. |
| PDF input | `{ type: "document", source: { type: "base64", media_type: "application/pdf", data } }` in `SDKUserMessage` content works. | P4 sends PDFs as document blocks. The path fallback is only for other types. |
| ExitPlanMode | Input is `{ plan, planFilePath }`, and it reaches `canUseTool`. In plan mode the agent writes the plan file to `~/.claude/plans/` without asking. Deny with `interrupt` ends the turn with `error_during_execution`. | PlanCard reads `input.plan`; approve = allow (+ optional `setPermissionMode`). |
| AskUserQuestion | Confirmed: allow with `updatedInput: { ...input, answers: { [question]: label } }`, and the agent sees the answer. | Implemented in P1. |
| Hook events | With `includeHookEvents: true` and an SDK callback hook, no `hook_*` messages appeared. | P7 hooks ticks need shell hooks from settings, or must be emitted by the bridge from its own callbacks. |
| Stream shape | `system/init` is re-emitted every turn. New messages seen in practice: `session_state_changed` (with the env flag), `thinking_tokens`, `post_turn_summary`, `commands_changed`, `rate_limit_event`. Thinking text is empty by default (display omitted). | The adapter keeps the first turn's start time and updates capabilities on each init. Thought bubbles need `thinking.display` set (P7). |
| Your setup loads | A session inherits the user's plugins, claude.ai connectors (listed with `source: "claudeai"`, `needs-auth` until signed in), skills and permission rules. | D6 holds with no extra work. |
| `allowedTools` vs `canUseTool` | The SDK warns that bare `allowedTools` entries bypass `canUseTool`. | Intended for the read-only set (D4). |

## 6. Phases

Each phase ships on its own and leaves the sample run working.

| Phase | Scope | Exit criteria | Size |
|---|---|---|---|
| **P1 · Runtime and protocol** ✅ | Add the SDK. `SessionManager`/`AgentSession` with streaming input. Recorder v2 with header, seq and resumable SSE. v1 shim. FakeRuntime. Session token. Remove the CLI spawner. **Spikes:** Skill input keys, PDF blocks, ExitPlanMode approval, whether hook events appear. | Multi-turn live session from the UI. Follow-up questions work. Interrupt works. v1 sample and a v2 fixture both replay. | M |
| **P2 · Model v2 and layout v2** ✅ | `SessionState`, scopes, tool registry (all built-ins, structured results), turn bands and lanes, inspector panel, incremental scene, spatial index. | Every built-in tool renders with a specific card. 1k-event fixture pans at 60 fps. | L |
| **P3 · Interactive control** ✅ | `canUseTool` → PermissionCard. AskUserQuestion → QuestionCard. ExitPlanMode → PlanCard. Gates on the canvas. Mode, model and effort switching. Send-while-running (next/now). Stop. | Question, permission and plan fixtures pass end to end under FakeRuntime and live. | M |
| **P4 · Files** ✅ | Upload route, composer attachments (drop, paste, picker), content-block builder, attachment nodes and Read-linking, embed-on-export. | Image, PDF and CSV attachments are each used correctly by the agent, and replay shows them. | S |
| **P5 · Integrations and `/setup`** ✅ | Default integration node, capability rail (read-only status), elicitation form and URL mode, skill chips, slash-command autocomplete, the `argus` MCP server (`declare_claim`, `cite_figure`, `list_capabilities`, `save_toolkit`) replacing text markers, stance scoring on `declare_claim`, the Argus plugin with the `setup` skill, toolkit schema, loader and template renderer. | Any MCP or skill call renders with zero config. `/setup` writes an approved toolkit and the canvas redraws with it. An elicitation round trip works. | M |
| **P6 · Subagents and background tasks** (frames, tasks and stop ✅; `agents` definitions and history to do) | Nested frames, task lifecycle (started, progress, updated, notification), background badges, `stopTask`, `agents` definitions in settings, `getSubagentMessages` for history. | Nested and background subagent fixtures lay out cleanly. A task can be stopped from the canvas. | M |
| **P7 · Sessions and polish** ✅ | Session list (resume, fork, rename, tag, delete), streaming text, cost/usage HUD, hooks ticks, compaction dividers, rate-limit banner, prompt suggestions, LOD rendering. | Sessions survive a bridge restart and resume where they left off. | M |

**Order and why:**
1. P1 → P2 first: everything else hangs off sessions, scopes and the registry.
2. P3 next: questions and permissions are what make it an *agent* console rather than a viewer, and they need gates from P2.
3. P4 before P5: small and independent.
4. P5 and P6 can run in parallel once P2 lands.

---

## 7. Risks

- **The SDK moves fast** (0.3.x, about 40 message variants, new ones arriving). Mitigations: pinned version, unknown messages preserved and shown in the inspector, the contract test, re-recorded fixtures on upgrade.
- **Toolkit quality depends on Claude's reading of its tools.** Bad entries can only mislabel or misplace a node; the schema blocks anything else, the user approves the diff, and deleting an entry falls back to the default node.
- **Unverified shapes:** Skill input, PDF blocks, ExitPlanMode approval, ElicitationRequest details on live servers, and how plugin skills are named as slash commands. Each is a P1 spike; the fallback paths above keep the plan intact if one goes the other way.
- **Long sessions and performance.** Layout v2 plus the incremental scene and spatial index are scheduled in P2, not deferred.
- **Install size.** The SDK pulls a roughly 250 MB platform binary as an optional dependency. That's fine locally; it's worth noting for CI caching.
