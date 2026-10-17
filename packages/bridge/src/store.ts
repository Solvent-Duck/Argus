// A list kept in two JSON files: the user's (written by /setup) and an optional project file in the working
// folder, whose items win by key. Both are watched, and every change is announced so open sessions can stream the
// new list. Files that fail validation are skipped with a warning. The toolkit and the team's presets use it.

import { existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface StoreKind<T> {
  /** for warnings: "toolkit", "presets" */
  name: string;
  parse(raw: unknown): { ok: true; items: T[] } | { ok: false; error: string };
  /** merges lists in order, later ones winning per key */
  merge(...lists: readonly (readonly T[])[]): T[];
}

export class MergedStore<T> {
  readonly userFile: string;
  readonly projectFile: string;
  private kind: StoreKind<T>;
  private user: T[] = [];
  private project: T[] = [];
  private listeners = new Set<(items: T[]) => void>();
  private watchers: { close(): void }[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(kind: StoreKind<T>, userFile: string, projectFile: string) {
    this.kind = kind;
    this.userFile = userFile;
    this.projectFile = projectFile;
    this.user = this.read(userFile);
    this.project = this.read(projectFile);
  }

  /** Merged items: project over user. */
  get items(): T[] {
    return this.kind.merge(this.user, this.project);
  }

  /** The files that currently contribute items. */
  get files(): string[] {
    return [this.user.length ? this.userFile : "", this.project.length ? this.projectFile : ""].filter(Boolean);
  }

  onChange(fn: (items: T[]) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Validates items and merges them into the user file by key (`replace` drops the old ones first). Written
   * atomically. Throws with a message the agent can act on when validation fails.
   */
  save(raw: unknown, { replace = false }: { replace?: boolean } = {}): { saved: number; total: number; file: string } {
    const r = this.kind.parse(raw);
    if (!r.ok) throw new Error(r.error);
    const next = this.kind.merge(replace ? [] : this.user, r.items);
    mkdirSync(dirname(this.userFile), { recursive: true });
    const tmp = `${this.userFile}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(tmp, this.userFile);
    this.user = next;
    this.announce();
    return { saved: r.items.length, total: next.length, file: this.userFile };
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
        // watching is a convenience; the list still loads at start and on save
      }
    }
  }

  reload(): void {
    const user = this.read(this.userFile);
    const project = this.read(this.projectFile);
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
    const items = this.items;
    for (const fn of this.listeners) fn(items);
  }

  private read(file: string): T[] {
    if (!existsSync(file)) return [];
    try {
      const r = this.kind.parse(JSON.parse(readFileSync(file, "utf8")));
      if (r.ok) return r.items;
      console.warn(`${this.kind.name}: ignoring ${file}:\n${r.error}`);
    } catch (err) {
      console.warn(`${this.kind.name}: could not read ${file}: ${(err as Error).message}`);
    }
    return [];
  }
}
