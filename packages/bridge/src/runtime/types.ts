// The seam between a session and whatever produces agent messages: the real Agent SDK, or the fake runtime.

import type {
  CanUseTool,
  EffortLevel,
  OnElicitation,
  PermissionMode,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@argus/core";

export interface SessionOptions {
  cwd: string;
  model?: string;
  permissionMode: PermissionMode;
  allowedTools: string[];
  appendSystemPrompt?: string;
  effort?: EffortLevel;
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
  close(): void;
}

export interface ModelChoice {
  value: string;
  displayName: string;
  description?: string;
}

export interface Runtime {
  name: "sdk" | "fake";
  start(init: RuntimeInit): RuntimeHandle;
}
