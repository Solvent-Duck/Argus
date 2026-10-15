// Splits an answer into its headline blurb and the rest, so Glance can put the visuals between them.
// The agent is asked to open with a short answer paragraph with no heading; older answers that don't are
// read for a "Bottom line"-style section instead.

const SUMMARY_HEADING =
  /^#{1,6}\s+(?:\*\*)?(?:bottom line|summary|tl;?dr|verdict|conclusion|short answer|the answer)\b/i;

const isProse = (p: string) => !/^#{1,6}\s/.test(p) && !/^\s*(?:[-*+•]|\d+[.)])\s/.test(p) && !/^\s*(```|\|)/.test(p);

export function splitLead(text: string): { lead: string; rest: string } {
  const paras = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const without = (...drop: number[]) => paras.filter((_, k) => !drop.includes(k)).join("\n\n");

  // the blurb the agent was asked to open with
  const first = paras[0];
  if (first !== undefined && isProse(first)) return { lead: first, rest: without(0) };

  // otherwise the paragraph under a summary heading, which may share the heading's block
  const at = paras.findIndex((p) => SUMMARY_HEADING.test(p));
  if (at >= 0) {
    const under = (paras[at] ?? "").split("\n").slice(1).join("\n").trim();
    if (under) return { lead: under, rest: without(at) };
    const next = paras.findIndex((p, k) => k > at && isProse(p));
    if (next >= 0) return { lead: paras[next] ?? "", rest: without(at, next) };
  }

  const any = paras.findIndex(isProse);
  if (any >= 0) return { lead: paras[any] ?? "", rest: without(any) };
  return { lead: "", rest: text };
}
