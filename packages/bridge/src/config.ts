import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * `LINEAR_API_KEY` from the repository's `.env`. Only that one: anything else in there would reach the agents, and an
 * Anthropic key among it would change how their runs are paid for.
 */
export function keysFrom(file: string): { LINEAR_API_KEY?: string } {
  try {
    const { LINEAR_API_KEY } = parseEnv(readFileSync(file, "utf8"));
    return LINEAR_API_KEY ? { LINEAR_API_KEY } : {};
  } catch {
    return {}; // there is no .env
  }
}

export interface Config {
  port: number;
  host: string;
  runtime: "sdk" | "fake";
  /** fake runtime: a recording or a folder of them to replay, and how much faster than recorded */
  scenario: string;
  fakeSpeed: number;
  model: string | undefined;
  permissionMode: PermissionMode;
  allowCode: boolean;
  allowWrite: boolean;
  stanceModel: string;
  stanceOn: boolean;
  /** build a deliverable from the answer when a turn ends without one (distill.ts) */
  distillModel: string;
  distillOn: boolean;
  /** finds things on the canvas and moves you to them (navigator.ts) */
  navigatorModel: string;
  /** how many of a session's agents may work at once */
  maxBusy: number;
  /** use this Claude Code binary instead of the one bundled with the SDK */
  claudePath: string | undefined;
  runsDir: string;
  /** where agents started outside Argus report through their hooks (~/.argus/inbox, or one beside the recordings under --fake) */
  inboxDir: string;
  /**
   * The port agents on other machines report to (`ingest.ts`), and the address it listens on; 0 leaves it off.
   * The token they must send is kept in `ingestTokenFile`.
   */
  ingestPort: number;
  ingestHost: string;
  ingestTokenFile: string;
  /** where the agent library and the user toolkit live (~/.argus by default) */
  argusHome: string;
  /** the user toolkit `/setup` saves to: ~/.argus/toolkit.json, or one beside the recordings under --fake */
  toolkitFile: string;
  /** the project's toolkit, whose entries win over the user's (argus.toolkit.json in the working folder) */
  projectToolkit: string;
  /** the team's task presets `/setup` saves to: ~/.argus/presets.json, or one beside the recordings under --fake */
  presetsFile: string;
  /** the project's presets, which win over the user's by id (argus.presets.json in the working folder) */
  projectPresets: string;
  /** reads tickets from Linear; empty leaves them out. Under --fake a recorded answer is read instead */
  linearKey: string;
  linearFile: string;
  /** the Argus plugin (brings the `setup` skill) */
  pluginDir: string;
  webDist: string;
  firstPrompt: string;
}

const VALUE_FLAGS = new Set([
  "--port",
  "--host",
  "--stance-model",
  "--distill-model",
  "--navigator-model",
  "--runs-dir",
  "--model",
  "--permission-mode",
  "--scenario",
  "--speed",
  "--max-busy",
  "--ingest-port",
  "--ingest-host",
]);
const BOOL_FLAGS = ["--fake", "--allow-code", "--allow-write", "--no-stance", "--no-distill"];
const MODES: PermissionMode[] = ["default", "acceptEdits", "plan", "auto", "dontAsk"];

export function parseConfig(argv: string[], env: NodeJS.ProcessEnv): Config {
  // `npm run start --runs-dir X` without a `--` makes the flag npm's (npm_config_runs_dir=true) and passes X on as a
  // first prompt, which would start a real session; refuse instead
  const swallowed = [...VALUE_FLAGS, ...BOOL_FLAGS].filter(
    (f) => env[`npm_config_${f.slice(2).replaceAll("-", "_")}`] !== undefined && !argv.includes(f),
  );
  if (swallowed.length)
    throw new Error(
      `npm read ${swallowed.join(", ")} as its own option, so the bridge never saw it. Put -- before bridge flags: npm start -- ${swallowed[0]} …`,
    );
  const flag = (name: string) => argv.includes(name);
  const opt = (name: string, dflt: string) => {
    const i = argv.indexOf(name);
    const v = i >= 0 ? argv[i + 1] : undefined;
    return v && !v.startsWith("--") ? v : dflt;
  };
  const firstPrompt = argv
    .filter((a, i) => !a.startsWith("--") && !VALUE_FLAGS.has(argv[i - 1] ?? ""))
    .join(" ")
    .trim();
  const mode = opt("--permission-mode", env.ARGUS_PERMISSION_MODE || "default") as PermissionMode;
  if (!MODES.includes(mode)) throw new Error(`--permission-mode must be one of ${MODES.join(", ")}`);
  const fake = flag("--fake") || env.ARGUS_RUNTIME === "fake";
  const runsDir = resolve(opt("--runs-dir", env.ARGUS_RUNS_DIR || join(REPO_ROOT, "runs")));
  const argusHome = resolve(env.ARGUS_HOME || join(homedir(), ".argus"));
  return {
    port: Number(opt("--port", env.PORT || "8787")),
    host: opt("--host", "127.0.0.1"),
    runtime: fake ? "fake" : "sdk",
    scenario: resolve(opt("--scenario", env.ARGUS_SCENARIO || join(REPO_ROOT, "fixtures/sessions"))),
    fakeSpeed: Number(opt("--speed", env.ARGUS_FAKE_SPEED || "2")),
    // research runs default to Opus rather than whatever the Claude Code CLI defaults to
    model: opt("--model", env.ARGUS_MODEL || "opus") || undefined,
    permissionMode: mode,
    allowCode: flag("--allow-code"),
    allowWrite: flag("--allow-write"),
    stanceModel: opt("--stance-model", env.ARGUS_STANCE_MODEL || "claude-haiku-5-5"),
    maxBusy: Math.max(1, Number(opt("--max-busy", env.ARGUS_MAX_BUSY || "4")) || 4),
    stanceOn: !fake && !flag("--no-stance") && !!(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN),
    distillModel: opt("--distill-model", env.ARGUS_DISTILL_MODEL || "claude-haiku-5-5"),
    navigatorModel: opt("--navigator-model", env.ARGUS_NAVIGATOR_MODEL || "claude-haiku-5-5"),
    // runs on the Agent SDK's Claude Code login, like the agents, so it needs no API key; never under --fake
    distillOn: !fake && !flag("--no-distill") && env.ARGUS_DISTILL !== "0",
    claudePath: env.ARGUS_CLAUDE_PATH ? resolve(env.ARGUS_CLAUDE_PATH) : undefined,
    runsDir,
    // a fake bridge must not consume what real sessions report
    inboxDir: resolve(env.ARGUS_INBOX || (fake ? join(runsDir, "inbox") : join(argusHome, "inbox"))),
    ingestPort: Number(opt("--ingest-port", env.ARGUS_INGEST_PORT || "0")) || 0,
    // this machine only unless told otherwise: another machine reaches it through a tunnel, or with --ingest-host
    ingestHost: opt("--ingest-host", env.ARGUS_INGEST_HOST || "127.0.0.1"),
    ingestTokenFile: fake ? join(runsDir, "ingest-token") : join(argusHome, "ingest-token"),
    argusHome,
    // a replayed /setup must not overwrite the toolkit real sessions use
    toolkitFile: resolve(
      env.ARGUS_TOOLKIT || (fake ? join(runsDir, "toolkit.fake.json") : join(argusHome, "toolkit.json")),
    ),
    projectToolkit: resolve(env.ARGUS_PROJECT_TOOLKIT || "argus.toolkit.json"),
    // a replayed /setup must not overwrite the presets real sessions use
    presetsFile: resolve(
      env.ARGUS_PRESETS || (fake ? join(runsDir, "presets.fake.json") : join(argusHome, "presets.json")),
    ),
    projectPresets: resolve(env.ARGUS_PROJECT_PRESETS || "argus.presets.json"),
    linearKey: fake ? "" : env.LINEAR_API_KEY || "",
    linearFile: fake ? join(runsDir, "linear.json") : env.ARGUS_LINEAR_FILE || "",
    pluginDir: join(REPO_ROOT, "packages/bridge/plugin"),
    webDist: join(REPO_ROOT, "apps/web/dist"),
    firstPrompt,
  };
}
