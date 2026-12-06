import { languageFromMetadata, pickFrom } from "@/features/translate/detectLanguage";
import type { SpeechVoice } from "./speech";

const normalizeTag = (tag: string) => tag.trim().toLowerCase().replaceAll("_", "-");
export const speechLanguageKey = (tag: string) => normalizeTag(tag).split("-")[0];

function metadataTag(metadata: string | null | undefined): string | undefined {
  const first = metadata?.trim().split(/[;,\s]+/)[0].replaceAll("_", "-");
  if (!first || !/^[a-z]{2,3}(?:-[a-z\d]+)*$/i.test(first) || /^(und|mul|mis|zxx)(?:-|$)/i.test(first)) return undefined;
  try {
    return Intl.getCanonicalLocales(first)[0];
  } catch {
    return undefined;
  }
}

/** Keep regional metadata for voice matching, with the reader's existing script and text detection. */
export function pickSpeechLanguage(text: string, metadata?: string | null): string {
  const knownLanguage = languageFromMetadata(metadata);
  const detected = pickFrom({ metadata, text });
  const tag = metadataTag(metadata);
  if (tag && (knownLanguage ? detected === knownLanguage : detected !== "ar")) return tag;
  return detected;
}

export function matchesSpeechLanguage(voice: SpeechVoice, language: string): boolean {
  return speechLanguageKey(voice.lang) === speechLanguageKey(language);
}

export function pickSpeechVoice(voices: readonly SpeechVoice[], language: string, preferredId?: string | null): SpeechVoice | undefined {
  const preferred = voices.find((voice) => voice.id === preferredId);
  const matching = voices.filter((voice) => matchesSpeechLanguage(voice, language));
  if (preferred && (matching.length === 0 || matching.includes(preferred))) return preferred;
  const tag = normalizeTag(language);
  const exact = matching.filter((voice) => normalizeTag(voice.lang) === tag);
  return exact.find((voice) => voice.default) ?? exact[0]
    ?? matching.find((voice) => voice.default) ?? matching[0]
    ?? voices.find((voice) => voice.default) ?? voices[0];
}
