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
        ...(o.resume?.sessionId ? { resume: o.resume.sessionId, ...(o.resume.fork ? { forkSession: true } : {}) } : {}),
        // follow-up suggestions for the composer, and hook runs for the canvas
        promptSuggestions: true,
        includeHookEvents: true,
        // ...plus the Argus plugin, which brings the `setup` skill (`/setup`)
        ...(o.plugins?.length ? { plugins: o.plugins.map((path) => ({ type: "local" as const, path })) } : {}),
        // only for each call's final token count; the runner drops the deltas
        includePartialMessages: true,
        // ...but not the CLI's output style: a terse style makes research answers thin
        settings: { outputStyle: "default" },
        canUseTool,
        onElicitation,
        ...(o.preToolUse
          ? {
              hooks: {
                PreToolUse: [
                  {
                    hooks: [
                      async (input) => {
                        if (input.hook_event_name !== "PreToolUse") return { continue: true };
                        const reason = o.preToolUse?.(input.tool_name, input.tool_input);
                        return reason
                          ? {
                              hookSpecificOutput: {
                                hookEventName: "PreToolUse" as const,
                                permissionDecision: "deny" as const,
                                permissionDecisionReason: reason,
                              },
                            }
                          : { continue: true };
                      },
                    ],
                  },
                ],
              },
            }
          : {}),
        // `env` replaces the child's environment, so keep the parent's.
        // ARGUS_HOSTED keeps Argus's own hooks (in the user's Claude Code settings) from reporting this session
        // twice; ARGUS_SESSION lets them tell the agents it launches which session started them
        env: {
          ...process.env,
          CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
          ARGUS_HOSTED: "1",
          ...(o.argusSession ? { ARGUS_SESSION: o.argusSession } : {}),
        },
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
      stopTask: (taskId) => q.stopTask(taskId),
      setModel: (model) => q.setModel(model),
      supportedModels: async () =>
        (await q.supportedModels()).map((m) => ({
          value: m.value,
          displayName: m.displayName,
          description: m.description,
        })),
      capabilities: async () => {
        const [servers, commands, agents] = await Promise.all([
          q.mcpServerStatus(),
          q.supportedCommands(),
          q.supportedAgents(),
        ]);
        return {
          mcpServers: servers.map((s) => ({
            name: s.name,
            status: s.status,
            ...(s.source ? { source: s.source } : {}),
            ...(s.error ? { error: s.error } : {}),
            ...(s.tools
              ? {
                  tools: s.tools.map((t) => ({
                    name: t.name,
                    ...(t.description ? { description: t.description.slice(0, 300) } : {}),
                    ...(t.annotations ? { annotations: t.annotations } : {}),
                  })),
                }
              : {}),
          })),
          commands: commands.map((c) => ({ name: c.name, description: c.description, argumentHint: c.argumentHint })),
          agents: agents.map((a) => ({ name: a.name, description: a.description })),
        };
      },
      close: () => q.close(),
    };
  },
};
