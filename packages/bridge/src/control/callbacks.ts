// Turns SDK host callbacks into control requests, and user answers back into SDK results.

import type { CanUseTool, OnElicitation, PermissionMode, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { ControlKind, ControlResponse } from "@argus/core";
import type { PendingControls } from "./pending.ts";

export function controlKind(toolName: string): ControlKind {
  if (toolName === "AskUserQuestion") return "question";
  if (toolName === "ExitPlanMode") return "plan";
  return "permission";
}

export function makeCanUseTool(controls: PendingControls, setMode: (mode: PermissionMode) => void): CanUseTool {
  return async (toolName, input, o) => {
    const kind = controlKind(toolName);
    const res = await controls.request(
      {
        kind,
        tool: toolName,
        tool_use_id: o.toolUseID,
        input,
        meta: compact({
          title: o.title,
          description: o.description,
          decisionReason: o.decisionReason,
          blockedPath: o.blockedPath,
          mcpServer: o.mcpServer,
          agentId: o.agentID,
          defaultToNo: o.defaultToNo,
          canAlwaysAllow: !!o.suggestions?.length && !o.suppressAlwaysAllowRule,
        }),
      },
      o.signal,
    );
    const out = toPermissionResult(input, res, o.suggestions);
    if (res?.kind === "plan" && res.approve && res.mode) setTimeout(() => setMode(res.mode as PermissionMode), 0);
    return out;
  };
}

export function toPermissionResult(
  input: Record<string, unknown>,
  res: ControlResponse | null,
  suggestions?: Parameters<CanUseTool>[2]["suggestions"],
): PermissionResult {
  if (!res) return { behavior: "deny", message: "The request was cancelled before the user answered." };
  switch (res.kind) {
    case "permission":
      return res.behavior === "allow"
        ? {
            behavior: "allow",
            updatedInput: input,
            ...(res.always && suggestions?.length ? { updatedPermissions: suggestions } : {}),
          }
        : { behavior: "deny", message: res.message || "The user declined this action.", interrupt: !!res.interrupt };
    case "question":
      return "answers" in res
        ? {
            behavior: "allow",
            updatedInput: {
              ...input,
              answers: res.answers,
              ...(res.annotations ? { annotations: res.annotations } : {}),
            },
          }
        : { behavior: "deny", message: "The user dismissed the question without answering." };
    case "plan":
      return res.approve
        ? { behavior: "allow", updatedInput: input }
        : {
            behavior: "deny",
            message: res.feedback
              ? `The user wants changes to the plan: ${res.feedback}`
              : "The user did not approve the plan. Keep planning.",
          };
    default:
      return { behavior: "deny", message: "Unexpected answer." };
  }
}

export function makeOnElicitation(controls: PendingControls): OnElicitation {
  return async (req, o) => {
    const res = await controls.request(
      {
        kind: "elicitation",
        meta: compact({
          serverName: req.serverName,
          message: req.message,
          mode: req.mode,
          url: req.url,
          elicitationId: req.elicitationId,
          requestedSchema: req.requestedSchema,
          title: req.title,
          displayName: req.displayName,
          description: req.description,
        }),
      },
      o.signal,
    );
    if (res?.kind !== "elicitation") return { action: "cancel" };
    return res.action === "accept"
      ? { action: "accept", content: (res.content ?? {}) as never }
      : { action: res.action };
  };
}

const compact = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ""));
