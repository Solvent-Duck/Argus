// Validates control answers arriving over HTTP before they reach the agent.

import type { ControlResponse } from "@argus/core";
import { z } from "zod";

const mode = z.enum(["default", "acceptEdits", "plan", "auto", "dontAsk"]); // never bypassPermissions from the UI

export const ControlResponseSchema: z.ZodType<ControlResponse> = z.union([
  z.object({ kind: z.literal("permission"), behavior: z.literal("allow"), always: z.boolean().optional() }),
  z.object({
    kind: z.literal("permission"),
    behavior: z.literal("deny"),
    message: z.string().max(2000).optional(),
    interrupt: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("question"),
    answers: z.record(z.string().max(2000), z.string().max(4000)),
    annotations: z.record(z.string(), z.object({ notes: z.string().max(4000).optional() })).optional(),
  }),
  z.object({ kind: z.literal("question"), dismissed: z.literal(true) }),
  z.object({ kind: z.literal("plan"), approve: z.literal(true), mode: mode.optional() }),
  z.object({ kind: z.literal("plan"), approve: z.literal(false), feedback: z.string().max(4000).optional() }),
  z.object({
    kind: z.literal("elicitation"),
    action: z.enum(["accept", "decline", "cancel"]),
    content: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({ kind: z.literal("dialog"), behavior: z.literal("completed"), result: z.unknown().optional() }),
  z.object({ kind: z.literal("dialog"), behavior: z.literal("cancelled") }),
]) as z.ZodType<ControlResponse>;
