// How an attached file shows up: a chip in the composer and chat, a thumbnail for images.

import type { AttachmentRef } from "@argus/core";
import { Glyph } from "../canvas/glyphs.tsx";
import { useApp } from "../engine/store.ts";

export const formatBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

/** Where to load an attachment from: bytes embedded in the recording, else the bridge that holds it. */
export function useAttachmentUrl(a: Pick<AttachmentRef, "id" | "mime" | "data">): string | null {
  const bridge = useApp((s) => s.bridge);
  if (a.data) return `data:${a.mime};base64,${a.data}`;
  return bridge ? `/api/attachments/${encodeURIComponent(a.id)}` : null;
}

export function AttachmentChip({ a, onRemove, busy }: { a: AttachmentRef; onRemove?: () => void; busy?: boolean }) {
  const url = useAttachmentUrl(a);
  const label = a.kind === "pdf" ? "PDF" : a.kind === "image" ? "Image" : a.kind === "text" ? "Text" : "File";
  return (
    <span className={`att-chip${busy ? " busy" : ""}`} title={`${a.name} · ${formatBytes(a.bytes)}`}>
      {a.kind === "image" && url ? <img src={url} alt="" /> : <Glyph name="attach" />}
      {url && !busy ? (
        <a href={url} target="_blank" rel="noopener noreferrer" className="att-name">
          {a.name}
        </a>
      ) : (
        <span className="att-name">{a.name}</span>
      )}
      <span className="att-meta">{busy ? "uploading…" : `${label} · ${formatBytes(a.bytes)}`}</span>
      {onRemove && (
        <button type="button" className="att-x" aria-label={`Remove ${a.name}`} onClick={onRemove}>
          ×
        </button>
      )}
    </span>
  );
}
