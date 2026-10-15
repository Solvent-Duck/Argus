// Voice dictation for the composer. `Transcriber` is the seam: the browser's SpeechRecognition is the
// only implementation today; a bridge-side Whisper one can replace it without touching the Composer.

export interface TranscriberHandlers {
  /** everything heard since start(): `final` is settled, `interim` may still change */
  onResult(final: string, interim: string): void;
  onEnd(): void;
  onError(message: string): void;
}

export interface Transcriber {
  start(h: TranscriberHandlers): void;
  stop(): void;
}

/** Joins dictated text onto what was already typed, with one space between them. */
export function mergeDictation(base: string, final: string, interim: string): string {
  const said = [final.trim(), interim.trim()].filter(Boolean).join(" ");
  if (!said) return base;
  if (!base || /\s$/.test(base)) return base + said;
  return `${base} ${said}`;
}

const ERRORS: Record<string, string> = {
  "not-allowed": "Microphone access was blocked. Allow it in the browser's site settings.",
  "service-not-allowed": "Microphone access was blocked. Allow it in the browser's site settings.",
  "audio-capture": "No microphone was found.",
  network: "Speech recognition needs a network connection.",
};

interface RecognitionResult {
  readonly isFinal: boolean;
  readonly 0: { readonly transcript: string };
}
interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type RecognitionCtor = new () => Recognition;

/** The browser's own recognizer (Chrome, Edge, Safari), or null where there is none. */
export function webSpeechTranscriber(): Transcriber | null {
  const w = globalThis as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  if (!Ctor) return null;
  let rec: Recognition | null = null;
  return {
    start(h) {
      const r = new Ctor();
      rec = r;
      r.continuous = true;
      r.interimResults = true;
      r.lang = navigator.language || "en-US";
      r.onresult = (e) => {
        let final = "";
        let interim = "";
        for (let i = 0; i < e.results.length; i++) {
          const res = e.results[i] as RecognitionResult;
          if (res.isFinal) final += res[0].transcript;
          else interim += res[0].transcript;
        }
        h.onResult(final, interim);
      };
      r.onerror = (e) => {
        if (e.error !== "no-speech" && e.error !== "aborted")
          h.onError(ERRORS[e.error] ?? `Dictation failed: ${e.error}`);
      };
      r.onend = () => {
        if (rec === r) rec = null;
        h.onEnd();
      };
      r.start();
    },
    stop() {
      rec?.stop();
    },
  };
}
