#!/usr/bin/env node
// Argus bridge.
//
//   npm start                         serve http://localhost:8787 (the built web app + API)
//   npm start -- "your question"      serve and start a session right away
//   npm start -- --fake               replay a recording instead of calling Claude (no tokens)
//
// Flags:  --port 8787  --host 127.0.0.1  --model <id|alias>  --permission-mode default|acceptEdits|plan|auto|dontAsk
//         --allow-code (python3)  --allow-write  --no-stance  --stance-model claude-haiku-5-5  --runs-dir ./runs  --max-busy 4
//         --fake  --scenario <recording.jsonl>  --speed 2
//         --ingest-port 8790  --ingest-host 127.0.0.1   (take reports from agents on other machines; see ingest.ts)
//         which repositories may report off this machine: none, until `npm run share -- allow <owner/name>` (share.ts)
//         relay: ARGUS_RELAY_URL and ARGUS_RELAY_TOKEN, or {"url", "token"} in ~/.argus/relay.json (see packages/relay)
// Env:    ANTHROPIC_API_KEY (stance scoring only), ARGUS_CLAUDE_PATH (use your own claude binary), ARGUS_RUNTIME=fake,
//         ARGUS_MODEL, ARGUS_PERMISSION_MODE, ARGUS_RUNS_DIR, ARGUS_SCENARIO, ARGUS_STANCE_MODEL,
//         ARGUS_HOME (~/.argus), ARGUS_TOOLKIT (the toolkit /setup saves), ARGUS_PROJECT_TOOLKIT (./argus.toolkit.json)

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseJsonl } from "@argus/core";
import { Asks } from "@argus/relay/asks";
import { keysFrom, parseConfig, REPO_ROOT } from "./config.ts";
import { askedHere, createIngest, ingestToken } from "./ingest.ts";
import { fakeRuntime } from "./runtime/fake.ts";
import { SessionManager } from "./runtime/manager.ts";
import { RelayPuller, relayTarget } from "./runtime/relay.ts";
import type { Runtime } from "./runtime/types.ts";
import { createBridge } from "./server.ts";
import { sharedRepositories } from "./share.ts";

const cfg = parseConfig(process.argv.slice(2), { ...keysFrom(join(REPO_ROOT, ".env")), ...process.env });
const runtime: Runtime =
  cfg.runtime === "fake"
    ? fakeRuntime(loadScenarios(cfg.scenario), { speed: cfg.fakeSpeed })
    : (await import("./runtime/sdk.ts")).sdkRuntime;
const sessions = new SessionManager(cfg, runtime);
sessions.toolkit.watch();
sessions.presets.watch();
sessions.inbox.start();

/** A recording, or a folder of them keyed by file name (the fake runtime picks one by name from the first message). */
function loadScenarios(path: string) {
  if (!statSync(path).isDirectory()) return parseJsonl(readFileSync(path, "utf8"));
  const files = readdirSync(path)
    .filter((f) => f.endsWith(".jsonl"))
    .sort();
  // the multi-turn question session plays when no name matches
  files.sort((a, b) => Number(b.startsWith("question")) - Number(a.startsWith("question")));
  return Object.fromEntries(files.map((f) => [basename(f, ".jsonl"), parseJsonl(readFileSync(join(path, f), "utf8"))]));
}
const bridge = createBridge(cfg, sessions);
// where agents on other machines report, when asked for: its own listener, apart from the bridge's
const inbox = sessions.inbox;
const asks = new Asks(() => inbox.watching());
const ingest = cfg.ingestPort
  ? createIngest({ dir: cfg.inboxDir, token: ingestToken(cfg.ingestTokenFile), asks }).listen(
      cfg.ingestPort,
      cfg.ingestHost,
    )
  : null;
if (ingest) inbox.reach(askedHere(asks));

// ...and the relay, for agents that cannot reach this machine at all: the bridge collects from it
const relayAt = cfg.runtime === "fake" && !process.env.ARGUS_RELAY_URL ? null : relayTarget(process.env, cfg.argusHome);
const relay = relayAt
  ? new RelayPuller(
      relayAt,
      cfg.inboxDir,
      () => inbox.watching(),
      () => sharedRepositories(cfg.argusHome).length > 0,
    )
  : null;
if (relay) inbox.reach(relay);
relay?.start();

bridge.server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code !== "EADDRINUSE") throw err;
  console.error(
    `Port ${cfg.port} is in use. Argus may be running already: open http://localhost:${cfg.port}, or choose another with --port.`,
  );
  process.exit(1);
});
bridge.server.listen(cfg.port, cfg.host, () => {
  console.log(`Argus bridge: http://localhost:${cfg.port}`);
  if (!existsSync(cfg.webDist)) console.log("  web app not built; run `npm run dev` for the dev server on :5173");
  console.log(
    cfg.runtime === "fake"
      ? `  runtime: fake, replaying ${cfg.scenario} at ${cfg.fakeSpeed}×`
      : `  runtime: Agent SDK${cfg.model ? ` (${cfg.model})` : ""}, permission mode ${cfg.permissionMode}`,
  );
  console.log(`  stance scoring: ${cfg.stanceOn ? `on (${cfg.stanceModel})` : "off"}`);
  console.log(`  distiller: ${cfg.distillOn ? `on (${cfg.distillModel})` : "off"}`);
  console.log(`  recordings: ${cfg.runsDir}`);
  console.log(`  inbox: ${cfg.inboxDir} (sessions started elsewhere; \`npm run hooks -- show claude\`)`);
  if (ingest)
    console.log(
      `  ingest: http://${cfg.ingestHost}:${cfg.ingestPort}/ingest (other machines; token in ${cfg.ingestTokenFile})`,
    );
  const shares = sharedRepositories(cfg.argusHome);
  console.log(
    shares.length
      ? `  may report off this machine: ${shares.join(", ")}`
      : "  local only: no repository may report off this machine (`npm run share -- list`)",
  );
  if (relayAt)
    console.log(`  relay: ${shares.length ? `collecting from ${relayAt.url}` : "not contacted while local only"}`);
  const tk = sessions.toolkit;
  console.log(`  toolkit: ${tk.entries.length} entries${tk.files.length ? ` from ${tk.files.join(", ")}` : ""}`);
  const ps = sessions.presets;
  console.log(`  team presets: ${ps.presets.length}${ps.files.length ? ` from ${ps.files.join(", ")}` : ""}`);
  if (cfg.firstPrompt) sessions.create(cfg.firstPrompt);
});

for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    sessions.closeAll();
    bridge.server.close();
    ingest?.close();
    relay?.stop();
    process.exit(0);
  });
