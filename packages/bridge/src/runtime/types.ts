// The seam between a session and whatever produces agent messages: the real Agent SDK, or the fake runtime.

import type {
  CanUseTool,
  EffortLevel,
  McpServerConfig,
  OnElicitation,
  PermissionMode,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@argus/core";
import type { ArgusHooks } from "../mcp/argus-server.ts";

export interface SessionOptions {
  cwd: string;
  /**
   * Where files the user attaches are put when that is not `cwd`: a session working in a folder the user chose
   * keeps them in its own folder, so nothing is added to the user's.
   */
  attachmentsDir?: string;
  /** the Argus session this agent belongs to, so agents it launches can name it as their parent */
  argusSession?: string;
  model?: string;
  permissionMode: PermissionMode;
  allowedTools: string[];
  /** tools the agent never sees: Claude Code's coding and admin tools that have no place in a research run */
  disallowedTools?: string[];
  appendSystemPrompt?: string;
  effort?: EffortLevel;
  /** in-process servers for this session, by name */
  mcpServers?: Record<string, McpServerConfig>;
  /** what the argus server's `/setup` tools reach; the fake runtime uses it to replay a saved toolkit */
  argus?: ArgusHooks;
  /**
   * Checked before every tool call, whatever the permission mode: a reason refuses the call (the agent sees it as
   * the tool's error). The SDK runtime runs it as a PreToolUse hook; the fake runtime before replaying a call.
   */
  preToolUse?: (tool: string, input: unknown) => string | null;
  /** local plugin folders to load (the Argus plugin with the `setup` skill) */
  plugins?: string[];
  /** continue an earlier session: the agent's SDK session id, and what it already did (for the fake runtime) */
  resume?: ResumeInfo;
  claudePath?: string;
}

export interface RuntimeInit {
  input: AsyncIterable<SDKUserMessage>;
  options: SessionOptions;
  canUseTool: CanUseTool;
  onElicitation: OnElicitation;
}

export interface RuntimeHandle {
  messages: AsyncIterable<AgentEvent>;
  interrupt(): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<void>;
  setModel(model?: string): Promise<void>;
  supportedModels(): Promise<ModelChoice[]>;
  /** stops a sub-agent or background task by its SDK task id; it ends with a `stopped` task_notification */
  stopTask?(taskId: string): Promise<void>;
  /** live capability details the init message does not carry: MCP tools with annotations, commands, agents */
  capabilities?(): Promise<LiveCapabilities>;
  close(): void;
}

export interface ResumeInfo {
  /** the SDK session to resume; absent if the agent never started */
  sessionId?: string;
  /** branch into a new SDK session instead of continuing the old one */
  fork: boolean;
  /** turns the agent already took, and its first message (the fake runtime picks its recording by it) */
  turns: number;
  firstText: string;
  /** what was said so far, for a runtime that cannot pick its own session up (or branch it) and starts a new one */
  transcript?: string;
}

export interface LiveCapabilities {
  mcpServers: {
    name: string;
    status: string;
    source?: string;
    error?: string;
    tools?: { name: string; description?: string; annotations?: Record<string, unknown> }[];
  }[];
  commands: { name: string; description: string; argumentHint?: string }[];
  agents: { name: string; description: string }[];
}

export interface ModelChoice {
  value: string;
  displayName: string;
  description?: string;
}

export interface Runtime {
  name: "sdk" | "fake" | "acp";
  start(init: RuntimeInit): RuntimeHandle;
}
