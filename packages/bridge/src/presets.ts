// The team's presets: `~/.argus/presets.json` (written by `/setup`) plus an optional `argus.presets.json` in the
// project, whose presets win by id; either may override a built-in by its id. Watched like the toolkit, and each
// agent's stream gets them as `argus/presets` so recordings replay with them.

import { mergePresets, type Preset, parsePresets } from "@argus/core";
import { MergedStore } from "./store.ts";

export class PresetStore extends MergedStore<Preset> {
  constructor(userFile: string, projectFile: string) {
    super(
      {
        name: "presets",
        parse: (raw) => {
          const r = parsePresets(raw);
          return r.ok ? { ok: true, items: r.presets } : r;
        },
        merge: mergePresets,
      },
      userFile,
      projectFile,
    );
  }

  get presets(): Preset[] {
    return this.items;
  }
}
