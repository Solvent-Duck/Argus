# Roadmap

"Figma-grade" here means: it stays smooth at any size of run, every element can be selected, inspected, searched and linked to, the camera never fights you, and it looks deliberate at every zoom level.

## M0 · Foundation (this commit)

Parity with the mockup, rebuilt so it can grow.

- [x] Typed monorepo: `@argus/core` (pure), `@argus/bridge` (Node), `@argus/web` (React + Vite)
- [x] Adapter, layout and scene graph separated from rendering; renderer-agnostic `Scene`
- [x] Checkpointed replay timeline (fast backwards scrubbing)
- [x] Custom camera with Figma input model, animated fit/follow, zoom HUD, keyboard shortcuts
- [x] Viewport culling, DOM-direct camera transforms
- [x] Selection and zoom-to-selection
- [x] Bridge hardening: local-only host/origin checks, JSON-only writes, unique run ids, stop endpoint
- [x] Stance scoring on the Anthropic SDK with structured outputs
- [x] Fake Claude binary for offline live-mode development
- [x] Unit tests (core, bridge, answer parsing), Playwright smoke tests, Biome, CI

## Next · Full Agent SDK support

Multi-turn sessions, MCP and connectors, skills, subagents, permission prompts, mid-run questions, plan approval, elicitations and file uploads. Plan: [plans/agent-sdk.md](plans/agent-sdk.md). It pulls several M1 and M2 items forward (incremental scene, spatial index, inspector).

## M1 · Canvas engine

- [x] **Spatial index** (uniform grid) for culling and hit testing instead of a linear scan
- [ ] **Level of detail**: below ~50% zoom draw cards as labelled blocks; below ~20% as coloured pills. Keeps text from turning to noise
- [ ] **Hybrid renderer**: edges and dots on a canvas2D/WebGL layer, cards stay DOM for crisp text and accessibility. Target 60fps at 2k nodes / 5k edges
- [x] **Incremental scene**: unchanged turn bands keep their nodes; only the active band rebuilds
- [~] **Perf harness**: synthetic runs (`syntheticSession`) and a local pan-frame-time check; CI budgets still to do
- [ ] **Minimap** with viewport rectangle and click-to-jump
- [ ] **Edge routing** that avoids cards; bundle parallel stance edges
- [ ] **Layout v2**: nested frames for sub-agents (`Task`/`Agent` tool), multi-turn runs, and branches; columns that wrap instead of growing tall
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
- [ ] Move the bridge from spawning the CLI to the Claude Agent SDK (typed messages, permission callbacks, interrupts)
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
