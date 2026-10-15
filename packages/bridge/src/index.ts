#!/usr/bin/env node
// Argus bridge.
//
//   npm start                         serve http://localhost:8787 (the built web app + API)
//   npm start -- "your question"      serve and start a session right away
//   npm start -- --fake               replay a recording instead of calling Claude (no tokens)
//
// Flags:  --port 8787  --host 127.0.0.1  --model <id|alias>  --permission-mode default|acceptEdits|plan|auto|dontAsk
//         --allow-code (python3)  --allow-write  --no-stance  --stance-model claude-haiku-5-5  --runs-dir ./runs
//         --fake  --scenario <recording.jsonl>  --speed 2
// Env:    ANTHROPIC_API_KEY (stance scoring only), ARGUS_CLAUDE_PATH (use your own claude binary), ARGUS_RUNTIME=fake,
//         ARGUS_MODEL, ARGUS_PERMISSION_MODE, ARGUS_RUNS_DIR, ARGUS_SCENARIO, ARGUS_STANCE_MODEL

import { existsSync, readFileSync } from "node:fs";
import { parseJsonl } from "@argus/core";
import { parseConfig } from "./config.ts";
import { fakeRuntime } from "./runtime/fake.ts";
import { SessionManager } from "./runtime/manager.ts";
import type { Runtime } from "./runtime/types.ts";
import { createBridge } from "./server.ts";

const cfg = parseConfig(process.argv.slice(2), process.env);
const runtime: Runtime =
  cfg.runtime === "fake"
    ? fakeRuntime(parseJsonl(readFileSync(cfg.scenario, "utf8")), { speed: cfg.fakeSpeed })
    : (await import("./runtime/sdk.ts")).sdkRuntime;
const sessions = new SessionManager(cfg, runtime);
const bridge = createBridge(cfg, sessions);

bridge.server.listen(cfg.port, cfg.host, () => {
  console.log(`Argus bridge: http://localhost:${cfg.port}`);
  if (!existsSync(cfg.webDist)) console.log("  web app not built; run `npm run dev` for the dev server on :5173");
  console.log(
    cfg.runtime === "fake"
      ? `  runtime: fake, replaying ${cfg.scenario} at ${cfg.fakeSpeed}×`
      : `  runtime: Agent SDK${cfg.model ? ` (${cfg.model})` : ""}, permission mode ${cfg.permissionMode}`,
  );
  console.log(`  stance scoring: ${cfg.stanceOn ? `on (${cfg.stanceModel})` : "off"}`);
  console.log(`  recordings: ${cfg.runsDir}`);
  if (cfg.firstPrompt) sessions.create(cfg.firstPrompt);
});

for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    sessions.closeAll();
    bridge.server.close();
    process.exit(0);
  });
