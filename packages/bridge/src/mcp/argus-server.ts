// The in-process `argus` MCP server: tools the agent calls to put charts and key findings on the canvas.
// The tools only validate and acknowledge. The canvas draws from the tool call in the event stream, so a
// recording replays the same visuals with no server involved. Validation errors go back to the agent so it can
// fix its call.

import {
  type AnyZodRawShape,
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { parseVisual, VISUAL_KINDS, type VisualKind, visualInputShapes } from "@argus/core";

export const ARGUS_SERVER = "argus";

const DESCRIPTIONS: Record<VisualKind, string> = {
  metric:
    "Show one key number on the canvas, optionally with a change against a baseline and a trend line. Use for a headline figure the answer rests on.",
  bar: "Show a bar chart on the canvas: compare values across categories, optionally as several series, grouped or stacked. Use for comparisons and rankings.",
  donut:
    "Show a donut chart on the canvas: how one whole divides into 3-6 parts. Use for shares and mixes at a glance; for close values or more parts use present_bar.",
  callout:
    "Show a key finding, decision or caveat on the canvas as a short highlighted statement. Use sparingly for the few conclusions that matter most.",
};

const GUIDANCE =
  " Pass `ref` for where the numbers came from (a URL you read, or tool:<tool_use id> for something you computed) so the canvas can check it. Reuse an `id` to revise a visual. Keep it to the few visuals that carry the answer.";

/** A fresh server per session: it remembers which ids it has shown so it can tell a revision from a new visual. */
export function createArgusServer(): McpSdkServerConfigWithInstance {
  const shown = new Set<string>();
  return createSdkMcpServer({
    name: ARGUS_SERVER,
    version: "0.1.0",
    tools: VISUAL_KINDS.map((kind) =>
      tool(
        `present_${kind}`,
        DESCRIPTIONS[kind] + GUIDANCE,
        visualInputShapes[kind] as AnyZodRawShape,
        async (args: Record<string, unknown>) => {
          const r = parseVisual({ kind, ...args });
          if (!r.ok)
            return { isError: true, content: [{ type: "text", text: `Not shown. Fix and call again:\n${r.error}` }] };
          const again = shown.has(r.visual.id);
          shown.add(r.visual.id);
          return {
            content: [
              {
                type: "text",
                text: `${again ? "Updated" : "Shown"} on the canvas: "${r.visual.title}" (${r.visual.id}).`,
              },
            ],
          };
        },
        { annotations: { readOnlyHint: true }, alwaysLoad: true },
      ),
    ),
  });
}
