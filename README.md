# Argus

See what every coding agent on your machine is doing, and answer the ones waiting on you. Argus watches Claude Code (and Codex, Cursor and Antigravity) and draws it as one canvas you zoom through:

1. **Every repository**, each as its git tree with who is on which branch.
2. **One repository**: more of its history, the files agents have open, and its tickets.
3. **Its agents**: a row each, with what they read, committed and did since.
4. **One agent**: its trace, step by step, and the sources behind its answer.

Click or pinch into something to go a level deeper; zoom out, press Escape or use the path at the top to go back up. Agents already in your terminals show up on their own, and you can also start new ones from the chat.

It runs on your own machine, for you alone: each person runs their own copy.

## Quick start

You need:

- macOS, Linux or WSL
- Node 22.18 or newer (24 LTS recommended), and Git
- [Claude Code](https://code.claude.com/docs), signed in. Sessions started in Argus and the navigator use that login and count against its usage.

```bash
git clone https://github.com/Solvent-Duck/Argus.git && cd Argus
npm install
npm run hooks -- install claude   # so the agents in your terminals show up
npm run build && npm start        # then open http://localhost:8787
```

Want to look around first? `npm run dev:fake`, open http://localhost:5173 and send anything in Chat: recorded sessions answer instead of Claude, so it needs no login and spends no usage.

**The hooks.** `install` adds Argus's entries to `~/.claude/settings.json` and leaves the rest of the file alone. Use `codex`, `cursor` or `antigravity` for those, `show` to print the change without making it, and `uninstall` to take it out. Sessions already open have to be restarted to appear. The hooks point at this folder, so run `install` again if you move it.

**Starting Cursor, Codex and Antigravity.** Argus can run them as well as watch them. Install the ones you use, sign in once, and pick one under "Runs on" on an agent's card:

| Agent | Install (macOS) | Sign in |
| --- | --- | --- |
| Cursor | `brew install --cask cursor-cli` | `cursor-agent login` |
| Codex | `brew install --cask codex && brew install codex-acp` | `codex login` |
| Google Antigravity | `brew install --cask antigravity-cli` | `agy login` |

`npm run agents -- start cursor --count 2 "the task"` starts them from a terminal, and `npm run agents -- wait <id>` prints what they said. In a Claude Code session opened in this folder, ask for it: "spin up 2 Cursor agents to do this" (the skill is `.claude/skills/agents`). What they ask permission for is answered in Argus.

**What is kept where.** Hook reports go to `~/.argus`, and sessions started in Argus are recorded in `runs/`, which Git ignores. Both can hold anything an agent read or typed, so look before you share a recording. The bridge listens on this machine only. Text leaves it when a model is asked something (your agents, the navigator, summaries of answers, source scoring if you turn it on), when Linear tickets are read if you add a key, and to a relay or another machine only from repositories you name ([What leaves your machine](#what-leaves-your-machine)).

**If something is off**

| You see | Do this |
| --- | --- |
| No sessions, though agents are running | Install the hooks, then restart those agents |
| "Port 8787 is in use" | Argus is already running, or pass another: `npm start -- --port 9000` |
| Codex sessions missing | Open Codex and run `/hooks` once to trust them |
| Old screens after an update | `npm install && npm run build`, then restart `npm start` |

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it fits together and [docs/ROADMAP.md](docs/ROADMAP.md) for where it is going.

## Using it

**Waiting agents** are counted at the top. Click the count, or press N and P, to step through them. What Claude Code asks permission for can be answered in Argus or in the terminal, whichever comes first. Codex asks in one place at a time: in Argus while it is on your screen, and in its terminal as soon as you press a key there. Sessions on other machines that report here can be answered the same way.

**Follow** goes along with agents as they work, to each document or ticket they open. Moving the canvas yourself stops it.

**Starting an agent.** Type in the chat to start a session; keep typing to continue it. While Claude works, **Enter** queues your message for when it finishes and **⌘↵** sends it now (stopping the current turn). Below the box you choose the folder, the permission mode (ask before acting, accept edits, plan first, auto), the model, and the effort for new sessions.

Attach files with the paperclip, by pasting, or by dropping them anywhere on the page (a dropped `.jsonl` opens as a run instead). Images and PDFs go to Claude directly; text, CSV, code and Office files are saved in the session's work folder for Claude to read. Attachments appear in an Inputs lane at the start of their turn, linked to wherever Claude read them.

**Agents.** A session can have several dedicated agents. The bar at the top of the chat shows them, with what each is doing; pick one to talk to it and see its work on the canvas, or type `@` in the message box. Open an agent's card (the chevron) to change its name, role, instructions, model and permissions, and save it to your library (`~/.argus/agents.json`, which starts with Claude, Researcher, Analyst and Reviewer). Everyone's messages share one thread; a sub-agent's run shows as a nested thread you can open.

When Claude needs permission, asks you a question, or wants a plan approved, a card appears in the chat, the step it is blocked on pulses on the canvas, and the session waits for you. **Stop** interrupts the current turn; **New chat** ends the session and clears the canvas.

Each step on the canvas shows the tokens it consumed: what a search, read or tool result added to Claude's context, and a thought's output. The header shows the run's output and current context size.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | For working on Argus: bridge on :8787 and web app on :5173, both reloading as you edit |
| `npm run dev:fake` | Same as `dev`, but the bridge replays recordings from `fixtures/sessions` instead of calling Claude. No tokens spent. Start your message with a recording's name (`permission-queue: …`, `plan-approve: …`) to pick it; otherwise you get the question session. |
| `npm run build && npm start` | Production: the bridge serves the built app and API on http://localhost:8787 |
| `npm start -- "your question"` | Serve and start a session immediately |
| `npm start -- --runs-dir ~/argus-runs --port 9000` | Bridge flags go after `--` (see below) |
| `npm run agents -- start codex "a task"` | Start agents in the Argus that is running, and `wait` for, message or `stop` them |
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

## What leaves your machine

Argus is local only. It can also follow sessions on other machines through a listener or a relay, and those reports hold prompts, commands and file contents, so nothing is sent to either until you name the repository it may come from:

```bash
npm run share -- allow owner/name    # or "owner/*"
npm run share -- list
npm run share -- local               # back to local only
```

The hook checks this before it sends anything, on the machine the session runs on, whatever address it has been given. A repository you have not named, or one Argus cannot identify, stays on that machine. The Fleet's header says which it is. In a cloud sandbox, set `ARGUS_SHARE` beside `ARGUS_URL` and `ARGUS_TOKEN`.

This is about Argus, not the agents: Claude Code, Codex, Cursor and Antigravity send what they read to their own providers, and Argus uses Claude to sum up the answers of agents you start in it. With a `LINEAR_API_KEY`, it looks tickets up in Linear by team and number. In a repository you have named, a report can still carry what a shell command printed from somewhere else.

## Canvas controls

Shift shortcuts and + / − work on an agent's canvas; the rest work everywhere.

| Input | Action |
| --- | --- |
| Scroll, or drag | Pan |
| Pinch, or ⌘/Ctrl + scroll | Zoom at the pointer |
| Click | Go into it, or open it: every repository, agent, commit, file, ticket and step |
| Space + drag, middle-drag | Pan |
| ⇧1 | Fit the whole run |
| ⇧2 / double-click | Zoom to the selected card |
| ⇧3 | Focus: zoom in a little on the active work and follow it |
| ⇧0, ⌘0 | Zoom to 100% |
| + / − | Zoom in / out |
| Escape | Close what is open, then go up a level |
| N, P | The next or previous agent waiting on you |

## Repo layout

```
packages/core     @argus/core    event types, adapter (events → state), layouts, camera math. No DOM.
packages/bridge   @argus/bridge  local Node server: Agent SDK sessions, controls (permissions, questions, plans), SSE, recording, stance scoring
packages/relay    @argus/relay   optional: collects reports from agents in the cloud or on other networks
apps/web          @argus/web     React app: canvas renderer, chat
fixtures/         recorded runs (v1) and sessions (v2) used by the app and tests
scripts/          scrub-recording.ts
docs/             architecture, roadmap, and the original mockup
```

## Contributing

Work on a branch and open a pull request against `main`; CI runs lint, typecheck, unit tests, the build and the browser tests. Before you push:

```bash
npm run format
npm run ci
npm run test:e2e
```

`npx playwright install chromium` gets the browser the last one needs, or put `PW_CHANNEL=chrome` in front to use your own Chrome. Use `npm run dev:fake` for interface work, and never let a test call a real model. [CLAUDE.md](CLAUDE.md) has the conventions, for people and for agents. Turn recordings into fixtures only through `scripts/scrub-recording.ts`, and read the result before committing it.

This repository carries its own Argus hook (`.claude/settings.json`, `.argus/hook.mjs`). It does nothing on your machine unless `ARGUS_URL`, `ARGUS_TOKEN` and `ARGUS_SHARE` are set in your environment.

The canvas grew out of the *Narrative Canvas* mockup, kept in [docs/reference/narrative-canvas](docs/reference/narrative-canvas).

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md): use it, change it and share it for any noncommercial purpose. Commercial use needs permission from the owner.
