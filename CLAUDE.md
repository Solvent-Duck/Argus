# Argus

Visualizer for Claude Code runs. Monorepo (npm workspaces): `packages/core` (pure TS, no DOM), `packages/bridge` (Node server), `packages/relay` (a small relay deployed on its own, no dependencies), `apps/web` (React + Vite). Read docs/ARCHITECTURE.md before structural changes; docs/ROADMAP.md tracks planned work.

## Commands

- `npm run dev` (bridge :8787 + web :5173), `npm run dev:fake` (fake runtime replaying `fixtures/sessions/question-multiturn.jsonl`; use this for UI work so nothing calls Claude)
- `npm test` (Vitest, all packages), `npm run typecheck`, `npm run lint`, `npm run format`
- `npm run test:e2e` (Playwright; locally `PW_CHANNEL=chrome npm run test:e2e`)
- `npm run ci` runs lint + typecheck + test + build

## Conventions

- Relative imports use `.ts`/`.tsx` extensions. Node runs bridge and core TypeScript directly, so only erasable syntax: no `enum`, no constructor parameter properties, no `namespace`.
- `@argus/core` must stay DOM-free and deterministic; add a test for any adapter or layout change (the sample run in `fixtures/runs` is the main fixture).
- Renderers consume `Scene`, never `RunState`.
- Everything drawn can be clicked: it opens in place, shows itself in full, or goes to the next thing (a ticket to the agent on it, a commit to the session that made it). Nothing on a canvas is a dead end; see "Everything is clickable" in docs/ROADMAP.md.
- Camera motion goes through `CameraController`, not React state.
- `docs/reference/narrative-canvas` is the original mockup, kept for reference. Do not edit it.
- Biome formats and lints; run `npm run format` before committing.
- Tests and e2e must never hit the real Agent SDK: use `fakeRuntime` / `--fake`. Record new fixtures deliberately and scrub them with `scripts/scrub-recording.ts`.
- Protocol changes go in `packages/core/src/events.ts`; keep `upgradeEvent` able to read older recordings.
