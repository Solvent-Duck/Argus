// The real runtime: one Agent SDK `query()` per session, fed by streaming input.

import { query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@argus/core";
import type { Runtime } from "./types.ts";

export const sdkRuntime: Runtime = {
  name: "sdk",
  start({ input, options: o, canUseTool, onElicitation }) {
    const q = query({
      prompt: input,
      options: {
        cwd: o.cwd,
        model: o.model,
        permissionMode: o.permissionMode,
        allowedTools: o.allowedTools,
        ...(o.disallowedTools ? { disallowedTools: o.disallowedTools } : {}),
        ...(o.effort ? { effort: o.effort } : {}),
        mcpServers: o.mcpServers,
        systemPrompt: o.appendSystemPrompt
          ? { type: "preset", preset: "claude_code", append: o.appendSystemPrompt }
          : { type: "preset", preset: "claude_code" },
        // Integrations come from the user's own Claude Code setup: MCP servers, connectors, skills, plugins.
        settingSources: ["user", "project", "local"],
        // only for each call's final token count; the runner drops the deltas
        includePartialMessages: true,
        // ...but not the CLI's output style: a terse style makes research answers thin
        settings: { outputStyle: "default" },
        canUseTool,
        onElicitation,
        // `env` replaces the child's environment, so keep the parent's.
        env: { ...process.env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" },
        pathToClaudeCodeExecutable: o.claudePath,
        stderr: (d) => process.stderr.write(d),
      },
    });
    return {
      messages: q as AsyncIterable<AgentEvent>,
      interrupt: async () => {
        await q.interrupt();
      },
      setPermissionMode: (mode) => q.setPermissionMode(mode),
      setModel: (model) => q.setModel(model),
      supportedModels: async () =>
        (await q.supportedModels()).map((m) => ({
          value: m.value,
          displayName: m.displayName,
          description: m.description,
        })),
      close: () => q.close(),
    };
  },
};
