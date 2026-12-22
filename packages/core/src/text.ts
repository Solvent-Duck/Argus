// Small string helpers shared by the adapter, the bridge and the UI.

export const domainOf = (u: string | undefined | null): string => {
  if (!u) return "";
  if (u.startsWith("file:")) return u.slice(5).split("/").pop() ?? "";
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u.slice(0, 40);
  }
};

export const clip = (s: unknown, n: number): string => {
  const t = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** Flattens tool_result content (string, or array of {text}) to plain text. */
export const textOf = (c: unknown): string => {
  if (typeof c === "string") return c;
  if (Array.isArray(c))
    return c.map((p) => (p && typeof p === "object" && "text" in p ? String(p.text ?? "") : "")).join("\n");
  if (c && typeof c === "object" && "text" in c) return String((c as { text: unknown }).text ?? "");
  return "";
};

export const basename = (p: unknown): string =>
  String(p ?? "")
    .split("/")
    .pop() ?? "";

export interface Link {
  url: string;
  title: string;
}

/**
 * Pulls result links out of Claude Code's WebSearch tool_result text, which embeds a JSON array after `Links:`.
 * Falls back to bare URLs in the text if that format changes.
 */
export function parseLinks(raw: unknown, max = 10): Link[] {
  const s = textOf(raw);
  const i = s.indexOf("Links:");
  if (i >= 0) {
    const start = s.indexOf("[", i);
    if (start >= 0) {
      let depth = 0;
      let inStr = false;
      let escp = false;
      for (let j = start; j < s.length; j++) {
        const ch = s[j];
        if (inStr) {
          if (escp) escp = false;
          else if (ch === "\\") escp = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === "[") depth++;
        else if (ch === "]") {
          depth--;
          if (depth === 0) {
            try {
              const arr: unknown = JSON.parse(s.slice(start, j + 1));
              if (Array.isArray(arr)) {
                return arr
                  .filter((l): l is { url: string; title?: string } => !!l && typeof l.url === "string")
                  .slice(0, max)
                  .map((l) => ({ url: l.url, title: l.title || domainOf(l.url) }));
              }
            } catch {
              /* fall through to URL scan */
            }
            break;
          }
        }
      }
    }
  }
  const urls = [...new Set(s.match(/https?:\/\/[^\s"'<>)\]]+/g) ?? [])];
  return urls.slice(0, max).map((url) => ({ url, title: domainOf(url) }));
}

// ---------- what the person said ----------

/**
 * A block a provider or its app puts around or beside what the person typed: an element in a tag of its own
 * making (`<system-reminder>`, `<side-sessions-event>`, `<bash-stdout>`). Those names have a hyphen or an underscore
 * in them, which the HTML a person might paste does not.
 */
const WRAPPER = /<([a-z][a-z0-9]*[-_][a-z0-9_-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;
/** How the Claude app hands a session a task from another session: background first, then the task. */
const BRIEF = /^Background \(from the session that started this one\):[\s\S]*?\n\s*Task:\s*\n/;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** The person's own words in a prompt as they wrote them: "" when it holds none (an event, a command they ran). */
export const unwrapPrompt = (prompt: unknown): string =>
  typeof prompt === "string" ? prompt.replace(BRIEF, "").replace(WRAPPER, " ").trim() : "";
/** The same on one line. */
export const saidIn = (prompt: unknown): string => oneLine(unwrapPrompt(prompt));

/** A prompt as a title: the person's words, or failing those what the prompt holds, without its tags. */
export const promptTitle = (prompt: unknown, max = 120): string =>
  (
    saidIn(prompt) || (typeof prompt === "string" ? oneLine(prompt.replace(/<\/?[a-z][\w-]*(?:\s[^>]*)?>/gi, " ")) : "")
  ).slice(0, max);

// ---------- markers the agent is asked to emit ----------

export const AXIS_RE = /\[\[axis:\s*([^\]]+?)\s*\]\]/g;
export const FIG_RE = /\[\[fig:\s*([^|\]]+?)\s*\|\s*([^|\]]+?)\s*\|\s*([^\]]+?)\s*\]\]/g;

export const stripMarkers = (s: string): string =>
  s
    .replace(AXIS_RE, "")
    .replace(FIG_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export const axesIn = (s: string): string[] => [...s.matchAll(AXIS_RE)].map((m) => (m[1] ?? "").trim()).filter(Boolean);

export interface FigureMarker {
  label: string;
  value: string;
  ref: string;
}
export const figuresIn = (s: string): FigureMarker[] =>
  [...s.matchAll(FIG_RE)].map((m) => ({
    label: (m[1] ?? "").trim(),
    value: (m[2] ?? "").trim(),
    ref: (m[3] ?? "").trim(),
  }));

/**
 * Argus runs Claude Code as a research agent, not a coding one. Without this it answers from the first few
 * search results, the way a coding agent treats a quick lookup.
 */
export const RESEARCH_INSTRUCTIONS = [
  "You are working as a research analyst. The user is watching your research unfold on a canvas, so do the research rather than answering from a first pass.",
  "Search broadly: break the question into its parts, search each, and follow up on gaps, contradictions and niche facts with more specific queries. A question with several parts usually takes 10 or more searches. Use extended search mode for hard-to-find, very recent or niche facts.",
  "Read primary sources with WebFetch when a search snippet is thin or a figure matters. Prefer filings, official announcements and reputable press over aggregators, and say when sources disagree.",
  "When something is not public, say so plainly after you have looked, give the best proxies you found, and say what would settle it.",
  "Write the final answer in this order. First, one answer paragraph with no heading or title above it: the direct answer in 2 or 3 dense sentences, about 60 words at most, giving the conclusion, the numbers it rests on and the main caveat. It is shown on its own as the headline, ahead of any visuals, so it must stand alone. Then the fuller explanation in short sections with headings, citing sources inline, and list the sources at the end.",
].join(" ");

/**
 * The brief for a session that works in a folder of the user's: a project, not a research question. Claude Code's
 * own prompt already says how to code, and the project's own instructions (its CLAUDE.md) load with the folder, so
 * this only says where it is and how to report.
 */
export const CODING_INSTRUCTIONS = [
  "You are working in the user's own project folder, and they are watching your work on a canvas. Follow the project's own instructions and conventions where it has them.",
  "Read the code a change touches before you make it, make the smallest change that does the job, and run the project's own checks when it has them and the change calls for it.",
  "Write the final answer in this order. First, one paragraph with no heading above it: what is now true, in 2 or 3 sentences, about 60 words at most, saying what you changed or found and what you did or did not verify. It is shown on its own as the headline, so it must stand alone. Then any detail the reader needs, briefly.",
].join(" ");

/**
 * The research lens: claims and key figures are calls on the argus server, so they arrive structured.
 * Older recordings used `[[axis:]]` and `[[fig:]]` text markers instead; the adapter still reads those.
 */
export const CLAIM_INSTRUCTIONS = [
  "While you work, when you settle on a specific claim you will weigh sources against, call mcp__argus__declare_claim with it as one short sentence.",
  "When your final answer rests on a key figure, call mcp__argus__cite_figure with its label, value and ref (the source URL, or tool:<tool_use id> if you computed it) before you write the answer.",
  "Keep both rare: at most 4 claims and 6 figures. Do not mention these tools.",
].join(" ");
