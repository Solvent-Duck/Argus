// Toolkit storage: `~/.argus/toolkit.json` (written by `/setup`) plus an optional `argus.toolkit.json` in the
// project, whose entries win. Both are watched, and every change is announced so open sessions can stream the
// new toolkit as `argus/toolkit` and the canvas redraws. Files that fail validation are skipped with a warning.

import { mergeToolkits, parseToolkit, type ToolkitEntry } from "@argus/core";
import { MergedStore } from "./store.ts";

export class ToolkitStore extends MergedStore<ToolkitEntry> {
  constructor(userFile: string, projectFile: string) {
    super(
      {
        name: "toolkit",
        parse: (raw) => {
          const r = parseToolkit(raw);
          return r.ok ? { ok: true, items: r.entries } : r;
        },
        merge: mergeToolkits,
      },
      userFile,
      projectFile,
    );
  }

  /** Merged entries: project over user. */
  get entries(): ToolkitEntry[] {
    return this.items;
  }
}
