// Stands in for an agent with Argus's hooks installed: `fake-hooked-agent.mjs <hook> <provider> <sessions> [next…]`.
// It reports one event for each of its sessions (comma-separated, in turn), then, as an agent's shell tool would,
// runs a command through a shell: another of itself, with the arguments that follow. `<provider>@<session>` is an
// agent whose provider told it that session is its parent.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [hook, who, sessions, ...next] = process.argv.slice(2);
const [provider, told] = who.split("@");
for (const id of sessions.split(",")) {
  const payload = provider === "antigravity" ? { conversationId: id } : { session_id: id, hook_event_name: "Stop" };
  // the way providers run a hook: a command line, handed to a shell
  execFileSync("sh", ["-c", `node "${hook}" ${provider}`], {
    input: JSON.stringify(payload),
    env: { ...process.env, ...(told ? { ARGUS_PARENT: told } : {}) },
  });
}
if (next.length)
  // `; true` keeps the shell in the process tree, where a lone command would replace it
  execFileSync("sh", ["-c", 'node "$@"; true', "sh", fileURLToPath(import.meta.url), hook, ...next], {
    stdio: "inherit",
  });
