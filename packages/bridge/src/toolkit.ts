// Toolkit storage: `~/.argus/toolkit.json` (written by `/setup`) plus an optional `argus.toolkit.json` in the
// project, whose entries win. Both are watched, and every change is announced so open sessions can stream the
// new toolkit as `argus/toolkit` and the canvas redraws. Files that fail validation are skipped with a warning.

import { existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { mergeToolkits, parseToolkit, type ToolkitEntry } from "@argus/core";

export class ToolkitStore {
  readonly userFile: string;
  readonly projectFile: string;
  private user: ToolkitEntry[] = [];
  private project: ToolkitEntry[] = [];
  private listeners = new Set<(entries: ToolkitEntry[]) => void>();
  private watchers: { close(): void }[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(userFile: string, projectFile: string) {
    this.userFile = userFile;
    this.projectFile = projectFile;
    this.user = read(userFile);
    this.project = read(projectFile);
  }

  /** Merged entries: project over user. */
  get entries(): ToolkitEntry[] {
    return mergeToolkits(this.user, this.project);
  }

  /** The files that currently contribute entries. */
  get files(): string[] {
    return [this.user.length ? this.userFile : "", this.project.length ? this.projectFile : ""].filter(Boolean);
  }

  onChange(fn: (entries: ToolkitEntry[]) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Validates entries and merges them into the user toolkit by `match` (`replace` drops the old entries first).
   * Written atomically. Throws with a message the agent can act on when validation fails.
   */
  save(raw: unknown, { replace = false }: { replace?: boolean } = {}): { saved: number; total: number; file: string } {
    const r = parseToolkit(raw);
    if (!r.ok) throw new Error(r.error);
    const next = mergeToolkits(replace ? [] : this.user, r.entries);
    mkdirSync(dirname(this.userFile), { recursive: true });
    const tmp = `${this.userFile}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(tmp, this.userFile);
    this.user = next;
    this.announce();
    return { saved: r.entries.length, total: next.length, file: this.userFile };
  }

  /** Watches both files' folders (a file may not exist yet) and reloads on change. */
  watch(): void {
    for (const file of [this.userFile, this.projectFile]) {
      const dir = dirname(file);
      if (!existsSync(dir)) continue;
      try {
        const w = watch(dir, (_e, name) => {
          if (name && !file.endsWith(String(name))) return;
          clearTimeout(this.timer);
          this.timer = setTimeout(() => this.reload(), 100);
        });
        w.unref?.();
        this.watchers.push(w);
      } catch {
        // watching is a convenience; the toolkit still loads at start and on save
      }
    }
  }

  reload(): void {
    const user = read(this.userFile);
    const project = read(this.projectFile);
    if (JSON.stringify([user, project]) === JSON.stringify([this.user, this.project])) return;
    this.user = user;
    this.project = project;
    this.announce();
  }

  close(): void {
    clearTimeout(this.timer);
    for (const w of this.watchers.splice(0)) w.close();
  }

  private announce(): void {
    const entries = this.entries;
    for (const fn of this.listeners) fn(entries);
  }
}

function read(file: string): ToolkitEntry[] {
  if (!existsSync(file)) return [];
  try {
    const r = parseToolkit(JSON.parse(readFileSync(file, "utf8")));
    if (r.ok) return r.entries;
    console.warn(`toolkit: ignoring ${file}:\n${r.error}`);
  } catch (err) {
    console.warn(`toolkit: could not read ${file}: ${(err as Error).message}`);
  }
  return [];
}
