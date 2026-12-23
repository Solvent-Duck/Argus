# Argus

A canvas that draws what an AI agent does while it works, next to the chat. Argus reads Claude Code's event stream and turns each event into one of a small set of shapes, so you can see how an answer was put together: what was searched, what was read, which sources agreed, what was computed, and which numbers made it into the answer.

It grew out of the *Narrative Canvas* mockup (kept verbatim in [docs/reference/narrative-canvas](docs/reference/narrative-canvas)). This repo is where it becomes a production, Figma-grade visualizer. See [docs/ROADMAP.md](docs/ROADMAP.md) for where it is going and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it fits together.

## Quick start

Needs Node 22.18+ (24 LTS recommended). Live sessions run on the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview), which ships its own Claude Code binary and uses your Claude Code login, settings, MCP servers, connectors, skills and plugins.

```bash
npm install
npm run dev        # bridge on :8787 + web app on :5173 (open http://localhost:5173)
```

Without a bridge the app opens on a recorded sample run; with one, it opens on a blank chat (the sample stays in the run picker). Type in the chat box to start a session; keep typing to continue it. While Claude works, **Enter** queues your message for when it finishes and **⌘↵** sends it now (stopping the current turn). Below the box you choose the permission mode (ask before acting, accept edits, plan first, auto), the model, and the effort for new sessions.

Attach files with the paperclip, by pasting, or by dropping them anywhere on the page (a dropped `.jsonl` opens as a run instead). Images and PDFs go to Claude directly; text, CSV, code and Office files are saved in the session's work folder for Claude to read. Attachments appear in an Inputs lane at the start of their turn, linked to wherever Claude read them.

**Agents.** A session can have several dedicated agents. The bar at the top of the chat shows them, with what each is doing; pick one to talk to it and see its work on the canvas, or type `@` in the message box. Open an agent's card (the chevron) to change its name, role, instructions, model and permissions, and save it to your library (`~/.argus/agents.json`, which starts with Claude, Researcher, Analyst and Reviewer). Everyone's messages share one thread; a sub-agent's run shows as a nested thread you can open.

When Claude needs permission, asks you a question, or wants a plan approved, a card appears in the chat, the step it is blocked on pulses on the canvas, and the session waits for you. **Stop** interrupts the current turn; **New chat** ends the session and clears the canvas.

Each step on the canvas shows the tokens it consumed: what a search, read or tool result added to Claude's context, and a thought's output. The header shows the run's output and current context size.

Other entry points:

| Command | What it does |
| --- | --- |
| `npm run dev:fake` | Same as `dev`, but the bridge replays recordings from `fixtures/sessions` instead of calling Claude. No tokens spent. Start your message with a recording's name (`permission-queue: …`, `plan-approve: …`) to pick it; otherwise you get the question session. |
| `npm run build && npm start` | Production: the bridge serves the built app and API on http://localhost:8787 |
| `npm start -- "your question"` | Serve and start a session immediately |
| `npm start -- --runs-dir ~/argus-runs --port 9000` | Bridge flags go after `--` (see below) |
| `npm test` | Unit tests (Vitest) for every package |
| `npm run test:e2e` | Browser tests (Playwright) against the production build. Add `PW_CHANNEL=chrome` to use your installed Chrome. |
| `npm run lint` / `npm run format` | Biome |
| `npm run ci` | Lint, typecheck, unit tests, build |
| `npm run eval:glance` | The glance eval: photographs fixture Boards with and without deliverables and asks a model what they show (about 30 turns on your Claude Code login, under $1.50; never in CI). Report in `eval-results/glance/results/` |
| `node scripts/unmet-report.ts` | What agents wanted to chart but couldn't (`present_view`'s `unmet` notes), grouped and counted across `runs/` and `fixtures/` |

Agents run as researchers, not with your Claude Code CLI defaults: Opus unless you pick another model, the default output style, a research brief in the system prompt, and Claude Code's coding and admin tools (cron, workflows, worktrees, …) hidden. Your MCP servers, connectors, skills and plugins still load.

Bridge flags go after `npm start --` (or `npm run dev:bridge --`); without the `--`, npm keeps a flag for itself and the bridge refuses to start rather than read its value as a question. Most have an environment variable too, which works from any script: `ARGUS_RUNS_DIR`, `ARGUS_MODEL`, `ARGUS_PERMISSION_MODE`, `ARGUS_RUNTIME=fake`, `ARGUS_SCENARIO`, `PORT`. Flags: `--model` (default `opus`, or `ARGUS_MODEL`), `--permission-mode` (`default`, `acceptEdits`, `plan`, `auto`, `dontAsk`), `--allow-code` (pre-approves `python3`), `--allow-write` (pre-approves writes), `--fake`, `--scenario`, `--speed`, `--port`, `--host`, `--no-stance`, `--stance-model`, `--no-distill`, `--distill-model`, `--navigator-model`, `--runs-dir`, `--max-busy` (how many of a session's agents may work at once, default 4, or `ARGUS_MAX_BUSY`). Read-only tools (search, fetch, read) never ask; everything else asks in the chat unless your Claude Code permission rules already allow it.

**Tickets** come from Linear. Put a personal API key in `.env` as `LINEAR_API_KEY` (see [.env.example](.env.example)) and restart; Argus only reads. Opening a repository on the Fleet then shows its tickets under its git tree. Name the team in that repository's `CLAUDE.md` with a line such as `linear: ARG / Argus` (the project is optional); without one, Argus goes by ticket ids in branch names, like `arg-61-totals`.

**The navigator** sits beside the fleet. Say what you want to see ("who is waiting?", "the refunds ticket", "which agent changed cart.ts?") and the canvas goes there. It reads the canvas as text and only moves you around it. To speak to an agent, open it and press "Talk to it". It runs on your Claude Code login with Haiku; `--navigator-model` (`ARGUS_NAVIGATOR_MODEL`) picks another model. The text it reads is at `/api/canvas`, for any agent of yours to read too.

**Source scoring** needs `ANTHROPIC_API_KEY` (see [.env.example](.env.example)). A small model labels where each fetched source stands on each claim the agent weighs and which organization its data really comes from. That fills the tallies on claim cards. Without a key everything else works and the tallies stay empty.

**Deliverables.** Agents declare what they are producing (`begin_task`, often from a preset: research, financials, diligence, sourcing, memo, email, or your team's own in `argus.presets.json`) and keep its steps and bottom line current, so the Board shows each agent's shape, verdict and progress before it answers. Charts come from `present_view`: the agent describes its data and intent, and fixed rules pick the chart (bar, line, area, donut, heatmap, table, scatter, waterfall, funnel, timeline or small multiples). Companies, findings and email drafts have fixed looks. Toolkit entries can map integration results (CRM searches, trackers, spreadsheets, drafts) straight onto the Board, and a turn that ends without a deliverable gets one distilled from its answer, labelled as such. See [docs/plans/deliverables.md](docs/plans/deliverables.md).

The run menu also has a generated **stress test** (10 turns, about 1.3k events) for checking the canvas at scale.

Every session is recorded to `runs/` as JSONL (protocol v2, including your answers to its questions) and appears in the run menu. **Download** in the session list exports a recording with attachments under 1 MB embedded. Drop any `.jsonl` file on the page to open it as it ended, including older v1 recordings and raw `claude -p --output-format stream-json --verbose` output. To turn a recording into a test fixture, run `node scripts/scrub-recording.ts runs/<id>.jsonl fixtures/sessions/<name>.jsonl`, which strips your paths and integrations.

## What you see

Each turn is one flow, read left to right: what set it off and what it read, its actions, then its answer and what it set going, with a line down to the next turn.

| Shape | Meaning | Drawn from |
| --- | --- | --- |
| Pill | Search | `WebSearch`, `Grep`, `Glob` |
| Dot | A search result (filled once read) | the search result |
| Page card | A source the agent read | `WebFetch`, `Read` |
| Quote chip | The passage it pulled | the fetch result |
| Diamond card | A claim being weighed, with its tally | `[[axis: …]]` marker + source scoring |
| Notched box | A computation | `Bash` and other tools |
| Violet card | An MCP tool or claude.ai connector, labelled with its server | `mcp__<server>__<tool>` |
| Amber card | A skill | `Skill` |
| Double-edged card | A sub-agent; its own work is tagged with it | `Agent` / `Task` |
| Card with an orange edge | A question or a plan for approval, with the answer | `AskUserQuestion`, `ExitPlanMode` |
| Checklist | The agent's plan | `TodoWrite`, `Task*` |
| Dashed box | A change to files | `Write`, `Edit`, or a shell command that writes |
| Blue card | A key figure in the answer, traced to its source | `[[fig: …]]` marker |
| Dark bubble, then a grey dot | Thinking | thinking blocks |

Point at a sentence in the answer to light up the sources behind it; point at a card to find the sentences it fed.

## Canvas controls

| Input | Action |
| --- | --- |
| Scroll, or drag | Pan |
| Pinch, or ⌘/Ctrl + scroll | Zoom at the pointer |
| Click a card | Inspect it: input, result, structured output, permission trail |
| Space + drag, middle-drag | Pan |
| ⇧1 | Fit the whole run |
| ⇧2 / double-click | Zoom to the selected card |
| ⇧3 | Focus: zoom in a little on the active work and follow it |
| ⇧0, ⌘0 | Zoom to 100% |
| + / − | Zoom in / out |
| K, J, L | Play/pause, back 5s, forward 5s |
| ← → (on the timeline) | Step 1s (⇧ for 5s) |

## Repo layout

```
packages/core     @argus/core    event types, adapter (events → state), layout + scene graph, timeline, camera math. No DOM.
packages/bridge   @argus/bridge  local Node server: Agent SDK sessions, controls (permissions, questions, plans), SSE, recording, stance scoring
apps/web          @argus/web     React app: canvas renderer, chat
fixtures/         recorded runs (v1) and sessions (v2) used by the app and tests
scripts/          scrub-recording.ts
docs/             architecture, roadmap, and the original mockup
```
