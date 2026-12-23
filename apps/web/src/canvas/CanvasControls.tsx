import { set, setTheme, showAllAgents, type Theme, useApp } from "../engine/store.ts";
import { Path } from "../fleet/Path.tsx";
import { ViewToggle } from "../glance/ViewToggle.tsx";
import { CapabilityRail } from "./CapabilityRail.tsx";
import { Glyph } from "./glyphs.tsx";

const NEXT_THEME: Record<Theme, Theme> = { system: "light", light: "dark", dark: "system" };
const THEME_LABEL: Record<Theme, string> = {
  system: "Theme: match system",
  light: "Theme: light",
  dark: "Theme: dark",
};

export function CanvasControls({
  zoom,
  follow,
  focus,
  onFollow,
  onFit,
  onFocus,
  onZoom,
}: {
  zoom: number;
  follow: boolean;
  focus: boolean;
  onFollow: () => void;
  onFit: () => void;
  onFocus: () => void;
  onZoom: (factor: number) => void;
}) {
  const legendOpen = useApp((s) => s.legendOpen);
  const hiddenCount = useApp((s) => (s.view === "team" ? s.hidden.size : 0));
  return (
    <>
      <div id="tl-controls" className="overlay">
        <Path />
      </div>
      <div id="br-controls" className="overlay">
        <button
          className="chipbtn"
          type="button"
          onClick={onFollow}
          title="Show the turn in hand and stay with it as it goes on"
          aria-pressed={follow && !focus}
        >
          {follow && !focus ? "Following" : "Follow"}
        </button>
        <button
          className="chipbtn wide-only"
          type="button"
          onClick={onFocus}
          title="Zoom in on what the agent is doing now and follow it (Shift+3)"
          aria-pressed={follow && focus}
        >
          Focus
        </button>
        <button
          className="chipbtn wide-only"
          type="button"
          onClick={onFit}
          title="Fit everything on the screen (Shift+1)"
        >
          Whole run
        </button>
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would bring form semantics to a toolbar */}
        <div className="zoomgroup" role="group" aria-label="Zoom">
          <button
            className="chipbtn icon"
            type="button"
            onClick={() => onZoom(0.8)}
            aria-label="Zoom out"
            title="Zoom out (−)"
          >
            −
          </button>
          <span className="zoomval" aria-live="polite">
            {Math.round(zoom * 100)}%
          </span>
          <button
            className="chipbtn icon"
            type="button"
            onClick={() => onZoom(1.25)}
            aria-label="Zoom in"
            title="Zoom in (+)"
          >
            +
          </button>
        </div>
        <button
          className="chipbtn keybtn"
          type="button"
          aria-expanded={legendOpen}
          onClick={() => set({ legendOpen: !legendOpen })}
        >
          Key
        </button>
        {hiddenCount > 0 && (
          <button
            className="chipbtn"
            type="button"
            onClick={showAllAgents}
            title="Put hidden agents back on the canvas"
          >
            {hiddenCount} hidden · Show
          </button>
        )}
      </div>
      <div id="tr-controls" className="overlay">
        <CapabilityRail />
        <ViewToggle />
        <ThemeButton />
      </div>
    </>
  );
}

export function ThemeButton() {
  const theme = useApp((s) => s.theme);
  return (
    <button
      className="chipbtn icon"
      type="button"
      onClick={() => setTheme(NEXT_THEME[theme])}
      aria-label={THEME_LABEL[theme]}
      title={THEME_LABEL[theme]}
    >
      <Glyph name={theme === "dark" ? "moon" : theme === "light" ? "sun" : "auto"} />
    </button>
  );
}
