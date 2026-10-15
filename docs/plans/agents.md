# Plan: multiple dedicated agents per session

Borrowed from Grok Bot's roster of named, specialized agents, adapted to Argus's layout: the canvas stays the main area and the chat stays on the right, so agents are chosen and edited from the chat panel rather than a separate roster column.

## Decisions

| | Choice |
|---|---|
| What runs now | Each agent in a session is its own Agent SDK session. Selecting an agent sends your messages to it and switches the canvas to its work. Agent-to-agent communication is rendered but not triggered yet. |
| Where agents live | A library (`~/.argus/agents.json`) of saved agents, seeded with a few specialists. A session copies agents from it; edits stay in the session unless saved back. |
| Chat | One shared thread, every message labelled with its agent. `@agent` works like a sub-agent: the mentioned agent gets its own microthread, shown as a nested thread node, collapsed by default, that you can open to see its process; it can also speak in the main thread. |

## Model

- **Workspace** (what the UI calls a session): an id, a roster of agent profiles, one recording, one event stream. Every event an agent produces is tagged `agent: <id>`; `_t` is relative to the workspace start, so agents share one clock.
- **Agent profile**: `id`, `name`, `role` (one line), `instructions` (appended to the system prompt), `model`, `permissionMode`, `effort`, `color`, and the `libraryId` it came from.
- **Events**: `argus/roster` (the profiles; emitted at start and on every change), existing events tagged with `agent`. Reserved for agent-to-agent: `argus/consult` `{id, from, to, question}` and `argus/consult_reply` `{id, from, text}`; the mentioned agent's own events carry `thread: <consult id>` so they group into its microthread.
- **Ids**: control and queue ids are prefixed with the agent (`lead.c3`), so answers route to the right agent.
- Recordings without `agent` tags belong to a single default agent, so everything recorded so far still replays.

## UI

- **Agent selector** at the top of the chat: avatars with live status (working, waiting for you, idle), the selected agent highlighted. The canvas follows the selection.
- **Agent card**: expands under the selector: name, role, instructions, model, mode, effort; Save to session, Save to library, Remove. "Add agent" picks from the library or starts blank.
- **Thread**: user messages show who they were addressed to; agent messages show the agent's name and color.
- **Composer**: addresses the selected agent; `@` opens an agent picker that switches who you are addressing.
- **Nested thread node**: a collapsed row in the thread ("Researcher looked into …, 6 steps"); expanding shows the steps and the result. Used now for SDK sub-agents (`Agent` tool calls and their scoped steps) and later for `@agent` consults.
- **Consult card** on the canvas: "Asked Analyst: …", with the reply when there is one; clicking switches the canvas to the other agent.

## Status

Phases 1–4 are done. Agent-to-agent messaging (offering `mcp__argus__consult_agent` to agents and routing it through the bridge) and group `@mentions` between agents are next.

## Phases

1. Core: profiles, roster and consult events, agent tagging, a workspace timeline holding one run state per agent and a merged thread.
2. Bridge: workspaces with lazily started agent sessions, prefixed ids, the library and roster routes, per-agent settings.
3. Web: workspace engine, agent selector and card, labelled thread, `@` picker, canvas following the selected agent.
4. Nested thread node (sub-agents now, consults later) and the consult card.
