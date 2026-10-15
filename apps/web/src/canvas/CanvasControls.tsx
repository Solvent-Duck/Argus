import { set, setTheme, type Theme, useApp } from "../engine/store.ts";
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
  onFit,
  onZoom,
}: {
  zoom: number;
  follow: boolean;
  onFit: () => void;
  onZoom: (factor: number) => void;
}) {
  const legendOpen = useApp((s) => s.legendOpen);
  const theme = useApp((s) => s.theme);
  return (
    <>
      <div id="tl-controls" className="overlay">
        <button
          className="chipbtn"
          type="button"
          onClick={onFit}
          title="Fit the whole run and follow new work (Shift+1)"
          aria-pressed={follow}
        >
          {follow ? "Following" : "Fit"}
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
          className="chipbtn"
          type="button"
          aria-expanded={legendOpen}
          onClick={() => set({ legendOpen: !legendOpen })}
        >
          Key
        </button>
      </div>
      <div id="tr-controls" className="overlay">
        <button
          className="chipbtn icon"
          type="button"
          onClick={() => setTheme(NEXT_THEME[theme])}
          aria-label={THEME_LABEL[theme]}
          title={THEME_LABEL[theme]}
        >
          <Glyph name={theme === "dark" ? "moon" : theme === "light" ? "sun" : "auto"} />
        </button>
      </div>
    </>
  );
}
