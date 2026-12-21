// File uploads. Files land in a staging folder first (so a first message can carry them before its session
// exists), then get copied into the session's work folder when the message is sent. Images and PDFs go to the
// model as content blocks; everything else is referenced by path for the agent to Read, which keeps large files
// out of the prompt. Recordings keep only the metadata and hash.

import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from "node:fs";
import type { IncomingMessage } from "node:http";
import { extname, join } from "node:path";
import type { AttachmentKind, AttachmentRef } from "@argus/core";

export interface StoredAttachment extends AttachmentRef {
  kind: AttachmentKind;
  /** absolute path of the staged file */
  file: string;
}

const IMAGE: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};
const TEXT = new Set([
  ".txt",
  ".md",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".xml",
  ".html",
  ".css",
  ".log",
  ".ini",
  ".toml",
  ".sql",
  ".py",
  ".js",
  ".mjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".swift",
  ".rb",
  ".php",
  ".c",
  ".h",
  ".cpp",
  ".cs",
  ".sh",
]);
const DOCS = new Set([".docx", ".xlsx", ".pptx", ".ipynb", ".rtf", ".odt"]);

/** Caps: images and PDFs are sent inline (base64 grows them by a third); other files are only read from disk. */
export const LIMITS = { image: 5 * 1024 * 1024, pdf: 20 * 1024 * 1024, file: 30 * 1024 * 1024 } as const;

export function classify(name: string): { kind: AttachmentKind; mime: string } | null {
  const ext = extname(name).toLowerCase();
  if (IMAGE[ext]) return { kind: "image", mime: IMAGE[ext] };
  if (ext === ".pdf") return { kind: "pdf", mime: "application/pdf" };
  if (TEXT.has(ext)) return { kind: "text", mime: "text/plain" };
  if (DOCS.has(ext)) return { kind: "file", mime: "application/octet-stream" };
  return null;
}

/** Keeps a readable name but nothing a path or shell could misread. */
export function safeName(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? "file";
  const cleaned = base
    .replace(/[^\w.\- ]+/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 100);
  return cleaned || "file";
}

export const ATTACHMENT_ID = /^[a-f0-9]{12}$/;

class UploadError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class AttachmentStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }

  /** Streams a request body to disk, enforcing the type allowlist and size caps as it goes. */
  async save(req: IncomingMessage, rawName: string): Promise<StoredAttachment> {
    const name = safeName(rawName);
    const type = classify(name);
    if (!type)
      throw new UploadError(415, `Argus can't attach ${extname(name) || "files without an extension"} files yet.`);
    const limit = LIMITS[type.kind === "text" ? "file" : type.kind];
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > limit) throw new UploadError(413, `${name} is larger than ${Math.round(limit / 1024 / 1024)} MB.`);

    const id = randomBytes(6).toString("hex");
    const file = join(this.dir, `${id}-${name}`);
    const hash = createHash("sha256");
    let bytes = 0;
    const out = createWriteStream(file);
    try {
      for await (const chunk of req) {
        bytes += (chunk as Buffer).length;
        if (bytes > limit) throw new UploadError(413, `${name} is larger than ${Math.round(limit / 1024 / 1024)} MB.`);
        hash.update(chunk as Buffer);
        if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      }
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    } catch (err) {
      out.destroy();
      if (existsSync(file)) unlinkSync(file);
      throw err;
    }
    if (!bytes) {
      unlinkSync(file);
      throw new UploadError(400, `${name} is empty.`);
    }
    return { id, name, mime: type.mime, kind: type.kind, bytes, sha256: hash.digest("hex"), file };
  }

  get(id: string): StoredAttachment | null {
    if (!ATTACHMENT_ID.test(id)) return null;
    const stored = readdirSync(this.dir).find((f) => f.startsWith(`${id}-`));
    if (!stored) return null;
    const file = join(this.dir, stored);
    const name = stored.slice(id.length + 1);
    const type = classify(name);
    if (!type) return null;
    return { id, name, ...type, bytes: statSync(file).size, file };
  }

  /** Resolves ids from a request, rejecting any that are unknown. */
  resolve(ids: unknown): StoredAttachment[] {
    if (ids === undefined) return [];
    if (!Array.isArray(ids) || ids.length > 20) throw new UploadError(400, "Attach at most 20 files per message.");
    return ids.map((id) => {
      const a = this.get(String(id));
      if (!a) throw new UploadError(400, "One of the attachments is gone. Attach it again.");
      return a;
    });
  }
}

/**
 * Puts attachments into a session's work folder and builds the message content: image and PDF blocks, then the
 * text with a note listing every file by its path in the work folder.
 */
export function buildContent(
  text: string,
  attachments: StoredAttachment[],
  workDir: string,
  /** the files are saved outside the agent's working folder, so it is told where by full path */
  elsewhere = false,
): { content: string | Record<string, unknown>[]; refs: AttachmentRef[] } {
  if (!attachments.length) return { content: text, refs: [] };
  const dir = join(workDir, "attachments");
  mkdirSync(dir, { recursive: true });
  const blocks: Record<string, unknown>[] = [];
  const refs: AttachmentRef[] = [];
  const used = new Set<string>();
  for (const a of attachments) {
    // keep the original name where possible, so the agent and the user talk about the same file
    let name = a.name;
    for (let n = 2; used.has(name) || existsSync(join(dir, name)); n++)
      name = `${a.name.replace(/(\.[^.]*)?$/, `-${n}$1`)}`;
    used.add(name);
    copyFileSync(a.file, join(dir, name));
    const path = `attachments/${name}`;
    refs.push({
      id: a.id,
      name: a.name,
      mime: a.mime,
      bytes: a.bytes,
      kind: a.kind,
      path,
      ...(a.sha256 ? { sha256: a.sha256 } : {}),
    });
    if (a.kind === "image")
      blocks.push({
        type: "image",
        source: { type: "base64", media_type: a.mime, data: readFileSync(a.file).toString("base64") },
      });
    if (a.kind === "pdf")
      blocks.push({
        type: "document",
        title: a.name,
        source: { type: "base64", media_type: "application/pdf", data: readFileSync(a.file).toString("base64") },
      });
  }
  const list = refs
    .map((r) => `- ${elsewhere ? join(workDir, r.path ?? "") : `./${r.path}`} (${r.kind}, ${formatBytes(r.bytes)})`)
    .join("\n");
  const note = `\n\nThe user attached ${refs.length === 1 ? "a file" : `${refs.length} files`}, saved ${elsewhere ? "outside your working folder, at" : "in your working folder"}:\n${list}`;
  return { content: [...blocks, { type: "text", text: `${text}${note}` }], refs };
}

export const formatBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
