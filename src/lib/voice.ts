export type SpeechLang = "en-IN" | "hi-IN";

export interface BrowserSpeechRecognitionResultItem {
  transcript: string;
}

export interface BrowserSpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: BrowserSpeechRecognitionResultItem | undefined;
}

export interface BrowserSpeechRecognitionEvent {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    [index: number]: BrowserSpeechRecognitionResult | undefined;
  };
}

export interface BrowserSpeechRecognitionErrorEvent {
  readonly error?: string;
}

export interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

type SpeechWindowLike = {
  SpeechRecognition?: BrowserSpeechRecognitionConstructor;
  webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
  speechSynthesis?: Pick<SpeechSynthesis, "speak" | "cancel">;
};

export function getSpeechRecognitionConstructor(
  win: SpeechWindowLike | null | undefined
): BrowserSpeechRecognitionConstructor | null {
  if (!win) return null;
  if (typeof win.SpeechRecognition === "function") {
    return win.SpeechRecognition;
  }
  if (typeof win.webkitSpeechRecognition === "function") {
    return win.webkitSpeechRecognition;
  }
  return null;
}

export function hasSpeechSynthesis(
  win: SpeechWindowLike | null | undefined
): boolean {
  return Boolean(
    win &&
      win.speechSynthesis &&
      typeof win.speechSynthesis.speak === "function" &&
      typeof win.speechSynthesis.cancel === "function"
  );
}

/**
 * Exact short yes words/phrases accepted for voice confirmation after a preview card.
 * Rejects extra words or background noise (e.g. "oh yes", "yes wait", "maybe").
 */
export const EXACT_SPOKEN_YES_WORDS: ReadonlySet<string> = new Set([
  "yes",
  "yep",
  "yeah",
  "yup",
  "ok",
  "okay",
  "sure",
  "confirm",
  "confirmed",
  "place it",
  "haan",
  "ha",
  "han",
  "haan ji",
  "theek hai",
  "kar do",
  "order kar do",
]);

export function normalizeSpokenTranscript(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replaceAll(/[.!,;:]+$/g, "")
    .replaceAll(/\s+/g, " ")
    .trim();
}

export function isExactSpokenYes(transcript: string): boolean {
  const normalized = normalizeSpokenTranscript(transcript);
  if (!normalized) return false;
  return EXACT_SPOKEN_YES_WORDS.has(normalized);
}

/**
 * Spoken confirmation is permitted ONLY when a preview card is actively shown
 * AND the entire transcript is exactly a yes word.
 */
export function canConfirmPreviewByVoice(input: {
  transcript: string;
  hasActivePreview: boolean;
}): boolean {
  if (!input.hasActivePreview) return false;
  return isExactSpokenYes(input.transcript);
}

/**
 * Extracts only the final assistant reply text parts, never tool traces.
 */
export function extractFinalAssistantText(
  parts: ReadonlyArray<{ type: string; text?: unknown }>
): string {
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.type === "text" && typeof part.text === "string") {
      const trimmed = part.text.trim();
      if (trimmed) chunks.push(trimmed);
    }
  }
  return chunks.join(" ").trim();
}
