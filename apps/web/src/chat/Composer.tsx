// The message box. Starts a session, continues one, queues follow-ups while Claude works or sends one
// right away (stopping the current turn), and sets the permission mode, model and effort.

import type { AttachmentRef, EffortName, PermissionModeName } from "@argus/core";
import {
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Glyph } from "../canvas/glyphs.tsx";
import { api, type ModelChoice, type SessionSettings } from "../engine/api.ts";
import { agentView, selectAgent } from "../engine/player.ts";
import { get, set, useApp } from "../engine/store.ts";
import { Avatar } from "./AgentBar.tsx";
import { agentStatus, isElsewhere, MODES, modesFor, saveDraft, useRoster } from "./agents.ts";
import { AttachmentChip } from "./attachments.tsx";
import { mergeDictation, type Transcriber, webSpeechTranscriber } from "./dictation.ts";
import { matchSlash, type SlashCommand, slashCommands, slashQuery } from "./slash.ts";

interface Pending {
  key: string;
  ref: AttachmentRef;
  uploading: boolean;
}
let pendingKey = 0;

const OWN_MODEL: ModelChoice[] = [{ value: "default", displayName: "Default" }];
const STATIC_MODELS: ModelChoice[] = [
  { value: "default", displayName: "Default model" },
  { value: "opus", displayName: "Opus" },
  { value: "sonnet", displayName: "Sonnet" },
  { value: "haiku", displayName: "Haiku" },
  { value: "fable", displayName: "Fable" },
];
const EFFORTS: { value: EffortName | ""; label: string }[] = [
  { value: "", label: "Effort" },
  { value: "low", label: "Low effort" },
  { value: "medium", label: "Medium effort" },
  { value: "high", label: "High effort" },
  { value: "xhigh", label: "Extra-high effort" },
  { value: "max", label: "Max effort" },
];

/** Toolbar labels for the permission modes; the menu keeps the full wording. */
const MODE_SHORT: Record<string, string> = {
  default: "Ask first",
  acceptEdits: "Accept edits",
  plan: "Plan first",
  auto: "Auto",
};

/** The picker's entry for typing a path. */
const OTHER_FOLDER = "\u0000other";
const storedFolder = (): string => {
  try {
    return localStorage.getItem("argus.folder") ?? "";
  } catch {
    return "";
  }
};

export function Composer() {
  useApp((s) => s.rev);
  const mode = useApp((s) => s.mode);
  const bridge = useApp((s) => s.bridge);
  const session = useApp((s) => s.session);
  const watching = useApp((s) => s.watching && s.mode === "live");
  const [q, setQ] = useState("");
  const [sending, setSending] = useState(false);
  const agent = useApp((s) => s.agent);
  const team = useApp((s) => s.draft);
  const [mention, setMention] = useState<string | null>(null);
  const [slash, setSlash] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [models, setModels] = useState<ModelChoice[]>(STATIC_MODELS);
  const [files, setFiles] = useState<Pending[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const incoming = useApp((s) => s.incomingFiles);
  const [listening, setListening] = useState(false);
  // where the next session's agents work: a folder of yours, or (empty) a scratch folder of the session's own
  const [folder, setFolder] = useState(storedFolder);
  const [folders, setFolders] = useState<string[]>([]);
  useEffect(() => {
    if (!bridge) return;
    // folders agents have worked in before, most recent first: the repositories on the fleet
    void api
      .sessions()
      .then((list) => setFolders([...new Set(list.map((s) => s.repo ?? s.cwd ?? "").filter(Boolean))].slice(0, 12)));
  }, [bridge]);
  const pickFolder = (value: string) => {
    let next = value;
    if (value === OTHER_FOLDER) {
      // a web page cannot browse folders by path, so it is typed
      const typed = window.prompt("Full path of the folder to work in (for example ~/code/my-project)", folder || "~/");
      if (typed === null) return;
      next = typed.trim();
    }
    setFolder(next);
    try {
      if (next) localStorage.setItem("argus.folder", next);
      else localStorage.removeItem("argus.folder");
    } catch {
      /* still applies for this visit */
    }
  };
  const voice = useRef<Transcriber | null>(null);
  const canDictate = useRef(webSpeechTranscriber() !== null).current;

  const toggleDictation = () => {
    if (voice.current) return voice.current.stop();
    const t = webSpeechTranscriber();
    if (!t) return;
    const base = textRef.current?.value ?? "";
    voice.current = t;
    setListening(true);
    t.start({
      onResult: (final, interim) => setQ(mergeDictation(base, final, interim)),
      onEnd: () => {
        voice.current = null;
        setListening(false);
      },
      onError: (message) => set({ notice: message }),
    });
    textRef.current?.focus();
  };
  useEffect(() => () => voice.current?.stop(), []);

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
  // the addressed agent's own status decides queue-or-send; others may be idle while it works
  const addressed = live ? agentStatus(agent).status : null;
  const busy = live && (addressed === "running" || addressed === "requires_action" || addressed === "starting");
  const canType = !!bridge && !sending;
  const caps = agentView().state.capabilities;
  const { agents: roster } = useRoster();
  const me = roster.find((a) => a.id === agent);
  const draftMe = team.find((a) => a.id === agent) ?? team[0];

  const liveId = live ? session.id : null;
  // an agent on another provider has models of its own, which it names once it has started
  const elsewhere = isElsewhere(live ? me : draftMe);
  useEffect(() => {
    const before = elsewhere ? OWN_MODEL : STATIC_MODELS;
    setModels(before);
    if (!liveId) return;
    let alive = true;
    void api.models(liveId, agent).then((list) => alive && list.length && setModels(list));
    return () => {
      alive = false;
    };
  }, [liveId, agent, elsewhere]);

  // live sessions show what the agent reports; otherwise the selected draft agent's settings
  const shownMode = (live ? caps?.permissionMode || me?.permissionMode : draftMe?.permissionMode) || "default";
  const modelNow = (live ? caps?.model || me?.model : draftMe?.model) || "default";
  // a session says which model it runs by name; the picker goes by value
  const shownModel = models.find((m) => m.value === modelNow || m.displayName === modelNow)?.value ?? modelNow;
  const shownEffort = (live ? caps?.effort || me?.effort : draftMe?.effort) || "";

  const changeSetting = async (patch: Pick<SessionSettings, "permissionMode" | "model" | "effort">) => {
    if (live && session) {
      try {
        await api.settings(session.id, patch, agent);
      } catch (err) {
        set({ notice: `Could not change that setting: ${(err as Error).message}` });
      }
    } else if (draftMe) {
      const next = { ...draftMe, ...patch };
      for (const k of ["permissionMode", "model", "effort"] as const)
        if (next[k] === "default" || next[k] === "") delete next[k];
      saveDraft(team.map((a) => (a.id === draftMe.id ? next : a)));
    }
  };

  // @ picks who you are talking to (agent-to-agent mentions come later)
  const onText = (value: string) => {
    setQ(value);
    const caret = textRef.current?.selectionStart ?? value.length;
    const m = /(^|\s)@([\w-]*)$/.exec(value.slice(0, caret));
    setMention(m && roster.length > 1 ? (m[2] ?? "") : null);
    setSlash(slashQuery(value, caret));
  };
  const commands = slash === null ? [] : matchSlash(slashCommands(caps), slash);
  const pickCommand = (c: SlashCommand) => {
    const caret = textRef.current?.selectionStart ?? q.length;
    setQ(`/${c.name} ${q.slice(caret).trimStart()}`);
    setSlash(null);
    textRef.current?.focus();
  };
  const mentionable =
    mention === null
      ? []
      : roster.filter((a) => a.name.toLowerCase().replace(/\s+/g, "").startsWith(mention.toLowerCase()));
  const pickMention = (a: { id: string; name: string }) => {
    const caret = textRef.current?.selectionStart ?? q.length;
    const before = q.slice(0, caret).replace(/@[\w-]*$/, `@${a.name.replace(/\s+/g, "")} `);
    setQ(before + q.slice(caret));
    setMention(null);
    if (live) selectAgent(a.id);
    else set({ agent: a.id });
    textRef.current?.focus();
  };

  const submit = async (now = false, e?: FormEvent) => {
    e?.preventDefault();
    const text = q.trim();
    if (!text || !canType || uploading) return;
    voice.current?.stop();
    setSending(true);
    const ids = files.map((f) => f.ref.id);
    try {
      if (live && session) await api.send(session.id, text, now ? "now" : "next", ids, agent);
      const to =
        live && session ? session.id : (await api.startSession(text, {}, ids, team, agent, folder || undefined)).id;
      // what was just asked for is what you want to watch
      set({ following: to });
      setQ("");
      setSlash(null);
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
      await api.interrupt(session.id, agent);
    } catch (err) {
      set({ notice: `Could not stop the agent: ${(err as Error).message}` });
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends an exact command as typed; Tab always completes
    const exact = commands.some((c) => c.name === slash);
    if (commands.length && (e.key === "Tab" || (e.key === "Enter" && !exact))) {
      e.preventDefault();
      pickCommand(commands[0] as SlashCommand);
      return;
    }
    if (e.key === "Escape" && slash !== null) return setSlash(null);
    if (mentionable.length && (e.key === "Enter" || e.key === "Tab")) {
      e.preventDefault();
      pickMention(mentionable[0] as { id: string; name: string });
      return;
    }
    if (e.key === "Escape" && mention !== null) return setMention(null);
    if (e.key === "Escape" && listening) return voice.current?.stop();
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit(busy && (e.metaKey || e.ctrlKey));
    }
  };

  const modeHint = MODES.find((m) => m.value === shownMode)?.hint ?? "";
  const hasModel = models.some((m) => m.value === shownModel);
  const modelLabel =
    shownModel === "default" ? "Model" : (models.find((m) => m.value === shownModel)?.displayName ?? shownModel);

  return (
    <form id="ask" onSubmit={(e) => void submit(false, e)}>
      {live && !busy && !q && (caps ? agentView().state.suggestions : []).length > 0 && (
        <div className="suggestions">
          {agentView().state.suggestions.map((s) => (
            <button
              key={s}
              type="button"
              className="suggestion"
              onClick={() => {
                setQ(s);
                textRef.current?.focus();
              }}
            >
              {s}
            </button>
          ))}
        </div>
      )}
      <div className="composer-box">
        {commands.length > 0 && (
          <div className="mention-menu slash-menu" role="listbox" aria-label="Commands">
            {commands.map((c, i) => (
              <button
                key={c.name}
                type="button"
                role="option"
                aria-selected={i === 0}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pickCommand(c)}
              >
                <Glyph name={c.skill ? "skill" : "slash"} />
                <b>/{c.name}</b>
                <span className="muted">{c.hint}</span>
              </button>
            ))}
          </div>
        )}
        {mentionable.length > 0 && (
          <div className="mention-menu" role="listbox" aria-label="Agents">
            {mentionable.map((a) => (
              <button
                key={a.id}
                type="button"
                role="option"
                aria-selected={a.id === agent}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pickMention(a)}
              >
                <Avatar agent={a} size={18} />
                <b>{a.name}</b>
                {a.role && <span className="muted">{a.role}</span>}
              </button>
            ))}
          </div>
        )}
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
        <textarea
          ref={textRef}
          id="q"
          rows={1}
          value={q}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={onKey}
          placeholder={
            !bridge
              ? "Start the local bridge to ask your own question"
              : watching
                ? "This session can only be watched. A message here starts a new one in Argus"
                : busy
                  ? `Queue a follow-up for ${me?.name ?? "Claude"}, or ⌘↵ to send it now`
                  : roster.length > 1
                    ? `Message ${me?.name ?? "Claude"}, or @ to pick another agent`
                    : live
                      ? `Reply to ${me?.name ?? "Claude"}`
                      : `Ask ${me?.name ?? "Claude"} anything`
          }
          disabled={!canType}
          aria-label="Question"
          onPaste={onPaste}
        />
        <div className="composer-bar">
          {bridge && (
            <>
              <button
                type="button"
                className="tool-btn"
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
              {!live && (
                <Pick
                  className="composer-opts folder"
                  label={folder ? (folder.split(/[\\/]/).filter(Boolean).pop() ?? folder) : "Scratch"}
                  hint={
                    folder
                      ? `The next session's agents work in ${folder}`
                      : "The next session's agents work in a scratch folder of their own. Pick a folder to work on a project."
                  }
                >
                  <select aria-label="Folder to work in" value={folder} onChange={(e) => pickFolder(e.target.value)}>
                    <option value="">Scratch folder</option>
                    {[...new Set([folder, ...folders].filter(Boolean))].map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                    <option value={OTHER_FOLDER}>Another folder…</option>
                  </select>
                </Pick>
              )}
              <Pick className="composer-opts mode" hint={modeHint} label={MODE_SHORT[shownMode] ?? shownMode}>
                <select
                  aria-label="Permission mode"
                  value={shownMode}
                  onChange={(e) => void changeSetting({ permissionMode: e.target.value as PermissionModeName })}
                >
                  {modesFor(live ? me : draftMe).map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </Pick>
            </>
          )}
          <span className="bar-gap" />
          {bridge && (
            <>
              <Pick className="composer-opts" label={modelLabel}>
                <select
                  aria-label="Model"
                  value={shownModel}
                  onChange={(e) => void changeSetting({ model: e.target.value })}
                >
                  {!hasModel && <option value={shownModel}>{shownModel}</option>}
                  {models.map((m) => (
                    <option key={m.value} value={m.value} title={m.description}>
                      {m.value === "default" ? "Model" : m.displayName}
                    </option>
                  ))}
                </select>
              </Pick>
              {/* set when a session starts, so there is nothing to pick once it has */}
              {!elsewhere && !live && (
                <Pick
                  className="composer-opts"
                  label={EFFORTS.find((x) => x.value === shownEffort)?.label ?? shownEffort}
                  hint="How hard Claude thinks"
                >
                  <select
                    aria-label="Effort"
                    value={shownEffort}
                    disabled={live}
                    onChange={(e) =>
                      void changeSetting({ effort: (e.target.value || undefined) as EffortName | undefined })
                    }
                  >
                    {EFFORTS.map((x) => (
                      <option key={x.value} value={x.value}>
                        {x.label}
                      </option>
                    ))}
                  </select>
                </Pick>
              )}
            </>
          )}
          {canType && (
            // shown even where the browser can't dictate, so the feature doesn't silently vanish
            <button
              type="button"
              className={`tool-btn mic-btn${listening ? " listening" : ""}`}
              aria-label={listening ? "Stop dictating" : "Dictate"}
              aria-pressed={listening}
              disabled={!canDictate}
              title={
                !canDictate
                  ? "Dictation needs a browser with speech recognition, such as Chrome, Edge or Safari"
                  : listening
                    ? "Stop dictating (Esc)"
                    : "Dictate with your voice"
              }
              onClick={toggleDictation}
            >
              <Glyph name="mic" />
            </button>
          )}
          {busy && (
            <>
              <button
                type="button"
                className="send-now"
                disabled={!canType || !q.trim()}
                onClick={() => void submit(true)}
                title="Stop the current turn and send this now (⌘↵)"
              >
                Send now
              </button>
              <button
                id="stop"
                type="button"
                onClick={() => void stop()}
                aria-label="Stop the agent"
                title="Stop the agent"
              >
                <Glyph name="stop" />
              </button>
            </>
          )}
          <button
            id="send"
            type="submit"
            aria-label={busy ? "Queue" : live ? "Send" : "Ask"}
            disabled={!canType || !q.trim() || uploading}
            title={uploading ? "Waiting for uploads" : busy ? "Queue for after this turn (↵)" : "Send (↵)"}
          >
            <Glyph name="send" />
          </button>
        </div>
      </div>
    </form>
  );
}

/** A select drawn as quiet text with a chevron, the way a toolbar setting should read. */
function Pick({
  className,
  hint,
  label,
  children,
}: {
  className?: string;
  hint?: string;
  label: string;
  children: ReactNode;
}) {
  // the label is drawn here so the control is as wide as what it says; the real select sits over it,
  // invisible, so clicks, keyboard and the native menu all still work
  return (
    <span className={`pick ${className ?? ""}`} title={hint}>
      <span className="pick-label">{label}</span>
      {children}
      <Glyph name="chevron" />
    </span>
  );
}
