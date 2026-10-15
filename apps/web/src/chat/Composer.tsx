// The message box. Starts a session, continues one, queues follow-ups while Claude works or sends one
// right away (stopping the current turn), and sets the permission mode, model and effort.

import type { AttachmentRef, EffortName, PermissionModeName } from "@argus/core";
import { type ClipboardEvent, type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Glyph } from "../canvas/glyphs.tsx";
import { api, type ModelChoice, type SessionSettings } from "../engine/api.ts";
import { timeline } from "../engine/player.ts";
import { get, set, useApp } from "../engine/store.ts";
import { AttachmentChip } from "./attachments.tsx";

interface Pending {
  key: string;
  ref: AttachmentRef;
  uploading: boolean;
}
let pendingKey = 0;

export const MODES: { value: PermissionModeName; label: string; hint: string }[] = [
  { value: "default", label: "Ask before acting", hint: "Claude asks before anything beyond searching and reading" },
  { value: "acceptEdits", label: "Accept edits", hint: "File edits go ahead; other actions still ask" },
  { value: "plan", label: "Plan first", hint: "Claude researches and proposes a plan for you to approve" },
  { value: "auto", label: "Auto", hint: "Claude decides what needs asking" },
];
const STATIC_MODELS: ModelChoice[] = [
  { value: "default", displayName: "Default model" },
  { value: "opus", displayName: "Opus" },
  { value: "sonnet", displayName: "Sonnet" },
  { value: "haiku", displayName: "Haiku" },
  { value: "fable", displayName: "Fable" },
];
const EFFORTS: { value: EffortName | ""; label: string }[] = [
  { value: "", label: "Default effort" },
  { value: "low", label: "Low effort" },
  { value: "medium", label: "Medium effort" },
  { value: "high", label: "High effort" },
  { value: "xhigh", label: "Extra-high effort" },
  { value: "max", label: "Max effort" },
];

const DRAFT_KEY = "argus.sessionSettings";
function loadDraft(): SessionSettings {
  try {
    return JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "{}") as SessionSettings;
  } catch {
    return {};
  }
}
function saveDraft(d: SessionSettings): void {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
  } catch {
    /* settings still apply for this page */
  }
}

export function Composer() {
  useApp((s) => s.rev);
  const mode = useApp((s) => s.mode);
  const bridge = useApp((s) => s.bridge);
  const session = useApp((s) => s.session);
  const [q, setQ] = useState("");
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState<SessionSettings>(loadDraft);
  const [models, setModels] = useState<ModelChoice[]>(STATIC_MODELS);
  const [files, setFiles] = useState<Pending[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const incoming = useApp((s) => s.incomingFiles);

  const addFiles = (list: Iterable<File>) => {
    if (!get().bridge) return set({ notice: "Start the local bridge to attach files." });
    for (const file of list) {
      const key = `p${++pendingKey}`;
      const placeholder: AttachmentRef = { id: key, name: file.name, mime: file.type, bytes: file.size };
      setFiles((fs) => [...fs, { key, ref: placeholder, uploading: true }]);
      api
        .upload(file)
        .then((ref) => setFiles((fs) => fs.map((f) => (f.key === key ? { key, ref, uploading: false } : f))))
        .catch((err) => {
          setFiles((fs) => fs.filter((f) => f.key !== key));
          set({ notice: `Could not attach ${file.name}: ${(err as Error).message}` });
        });
    }
  };
  // files dropped anywhere on the page land here
  // biome-ignore lint/correctness/useExhaustiveDependencies: addFiles is stable enough; run once per drop
  useEffect(() => {
    if (!incoming?.length) return;
    set({ incomingFiles: null });
    addFiles(incoming);
  }, [incoming]);
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...e.clipboardData.files];
    if (!pasted.length) return;
    e.preventDefault();
    addFiles(pasted);
  };
  const uploading = files.some((f) => f.uploading);

  // Attached to an open session: messages continue it. Otherwise the composer starts a new one.
  const live = mode === "live" && !!session && session.status !== "closed";
  const busy =
    live && (session.status === "running" || session.status === "requires_action" || session.status === "starting");
  const canType = !!bridge && !sending;
  const caps = timeline.state.capabilities;

  const liveId = live ? session.id : null;
  useEffect(() => {
    if (!liveId) return setModels(STATIC_MODELS);
    let alive = true;
    void api.models(liveId).then((list) => alive && list.length && setModels(list));
    return () => {
      alive = false;
    };
  }, [liveId]);

  // live sessions show what the session reports; otherwise the draft for the next session
  const shownMode = (live ? caps?.permissionMode : draft.permissionMode) || "default";
  const shownModel = (live ? caps?.model : draft.model) || "default";
  const shownEffort = (live ? caps?.effort : draft.effort) || "";

  const changeSetting = async (patch: Pick<SessionSettings, "permissionMode" | "model">) => {
    if (live && session) {
      try {
        await api.settings(session.id, patch);
      } catch (err) {
        set({ notice: `Could not change that setting: ${(err as Error).message}` });
      }
    } else {
      const next = { ...draft, ...patch };
      setDraft(next);
      saveDraft(next);
    }
  };

  const submit = async (now = false, e?: FormEvent) => {
    e?.preventDefault();
    const text = q.trim();
    if (!text || !canType || uploading) return;
    setSending(true);
    const ids = files.map((f) => f.ref.id);
    try {
      if (live && session) await api.send(session.id, text, now ? "now" : "next", ids);
      else await api.startSession(text, cleanDraft(draft), ids);
      setQ("");
      setFiles([]);
    } catch (err) {
      set({ notice: `The bridge could not send that: ${(err as Error).message}` });
    } finally {
      setSending(false);
    }
  };
  const stop = async () => {
    if (!session) return;
    try {
      await api.interrupt(session.id);
    } catch (err) {
      set({ notice: `Could not stop the agent: ${(err as Error).message}` });
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit(busy && (e.metaKey || e.ctrlKey));
    }
  };

  const modeHint = MODES.find((m) => m.value === shownMode)?.hint ?? "";
  const hasModel = models.some((m) => m.value === shownModel);

  return (
    <form id="ask" onSubmit={(e) => void submit(false, e)}>
      {files.length > 0 && (
        <div className="composer-files">
          {files.map((f) => (
            <AttachmentChip
              key={f.key}
              a={f.ref}
              busy={f.uploading}
              onRemove={() => setFiles((fs) => fs.filter((x) => x.key !== f.key))}
            />
          ))}
        </div>
      )}
      <div className="composer-main">
        <textarea
          id="q"
          rows={1}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKey}
          placeholder={
            !bridge
              ? "Start the local bridge to ask your own question"
              : busy
                ? "Queue a follow-up, or ⌘↵ to send it now"
                : live
                  ? "Reply to Claude"
                  : "Ask Claude anything"
          }
          disabled={!canType}
          aria-label="Question"
          onPaste={onPaste}
        />
        {bridge && (
          <>
            <button
              type="button"
              className="attach-btn"
              aria-label="Attach files"
              title="Attach files (or drop them anywhere, or paste)"
              onClick={() => fileInput.current?.click()}
            >
              <Glyph name="attach" />
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              aria-label="Choose files to attach"
              onChange={(e) => {
                if (e.target.files) addFiles([...e.target.files]);
                e.target.value = "";
              }}
            />
          </>
        )}
        {busy && (
          <button
            id="stop"
            type="button"
            onClick={() => void stop()}
            aria-label="Stop the agent"
            title="Stop the agent"
          >
            <Glyph name="stop" />
          </button>
        )}
        <div className="send-group">
          <button
            id="send"
            type="submit"
            disabled={!canType || !q.trim() || uploading}
            title={uploading ? "Waiting for uploads" : undefined}
          >
            {busy ? "Queue" : live ? "Send" : "Ask"}
          </button>
          {busy && (
            <button
              type="button"
              className="send-now"
              disabled={!canType || !q.trim()}
              onClick={() => void submit(true)}
              title="Stop the current turn and send this now (⌘↵)"
            >
              Send now
            </button>
          )}
        </div>
      </div>
      {bridge && (
        <div className="composer-opts">
          <select
            aria-label="Permission mode"
            value={shownMode}
            onChange={(e) => void changeSetting({ permissionMode: e.target.value as PermissionModeName })}
            title={modeHint}
          >
            {MODES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
          <select aria-label="Model" value={shownModel} onChange={(e) => void changeSetting({ model: e.target.value })}>
            {!hasModel && <option value={shownModel}>{shownModel}</option>}
            {models.map((m) => (
              <option key={m.value} value={m.value} title={m.description}>
                {m.displayName}
              </option>
            ))}
          </select>
          <select
            aria-label="Effort"
            value={shownEffort}
            disabled={live}
            title={live ? "Effort is set when a session starts" : "How hard Claude thinks"}
            onChange={(e) => {
              const next = { ...draft, effort: (e.target.value || undefined) as EffortName | undefined };
              setDraft(next);
              saveDraft(next);
            }}
          >
            {EFFORTS.map((x) => (
              <option key={x.value} value={x.value}>
                {x.label}
              </option>
            ))}
          </select>
        </div>
      )}
    </form>
  );
}

function cleanDraft(d: SessionSettings): SessionSettings {
  return {
    ...(d.permissionMode && d.permissionMode !== "default" ? { permissionMode: d.permissionMode } : {}),
    ...(d.model && d.model !== "default" ? { model: d.model } : {}),
    ...(d.effort ? { effort: d.effort } : {}),
  };
}
