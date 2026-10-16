import { useApp } from "../engine/store.ts";
import { Glyph, type GlyphName, KIND_COLOR } from "./glyphs.tsx";

const ITEMS: [GlyphName, string][] = [
  ["attach", "Attached file"],
  ["query", "Search"],
  ["source", "Source read"],
  ["extract", "Passage pulled"],
  ["choice", "Claim weighed"],
  ["transform", "Computation"],
  ["effect", "Changed files"],
  ["integration", "MCP / connector"],
  ["skill", "Skill"],
  ["agent", "Sub-agent"],
  ["consult", "Asked another agent"],
  ["doc", "Team note"],
  ["question", "Question / approval"],
  ["todo", "Plan / todos"],
  ["artifact", "Key figure"],
  ["thought", "Thinking"],
];

const KEYS: [string, string][] = [
  ["Scroll / drag", "Pan"],
  ["Pinch / ⌘ scroll", "Zoom"],
  ["⇧1", "Fit and follow"],
  ["⇧2", "Zoom to selection"],
  ["⇧3", "Focus on active work"],
  ["⇧0", "Zoom to 100%"],
  ["K", "Play / pause"],
];

export function Legend() {
  const open = useApp((s) => s.legendOpen);
  if (!open) return null;
  return (
    <div id="legend" className="noscroll">
      <div className="kinds">
        {ITEMS.map(([k, label]) => (
          <div key={k}>
            <span style={{ color: `var(${KIND_COLOR[k]})` }}>
              <Glyph name={k} />
            </span>
            {label}
          </div>
        ))}
      </div>
      <div className="keys">
        {KEYS.map(([k, label]) => (
          <div key={k}>
            <kbd>{k}</kbd>
            {label}
          </div>
        ))}
      </div>
    </div>
  );
}
