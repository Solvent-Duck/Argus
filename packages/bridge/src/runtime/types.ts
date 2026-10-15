// The seam between a session and whatever produces agent messages: the real Agent SDK, or the fake runtime.

import type { CanUseTool, OnElicitation, PermissionMode, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@argus/core";

export interface SessionOptions {
  cwd: string;
  model?: string;
  permissionMode: PermissionMode;
  allowedTools: string[];
  appendSystemPrompt?: string;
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
  close(): void;
}

export interface Runtime {
  name: "sdk" | "fake";
  start(init: RuntimeInit): RuntimeHandle;
}
