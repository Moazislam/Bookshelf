import { canonicalMetadataTag, languageFromMetadata, normalizeLanguageTag, pickTextLanguage, primaryLanguageTag } from "@/lib/language";
import type { SpeechVoice } from "./speech";

export const speechLanguageKey = primaryLanguageTag;

/** Keep regional metadata for voice matching, with the reader's existing script and text detection. */
export function pickSpeechLanguage(text: string, metadata?: string | null): string {
  const knownLanguage = languageFromMetadata(metadata);
  const detected = pickTextLanguage(text, knownLanguage);
  const tag = canonicalMetadataTag(metadata);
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
  const tag = normalizeLanguageTag(language);
  const exact = matching.filter((voice) => normalizeLanguageTag(voice.lang) === tag);
  return (
    exact.find((voice) => voice.default) ??
    exact[0] ??
    matching.find((voice) => voice.default) ??
    matching[0] ??
    voices.find((voice) => voice.default) ??
    voices[0]
  );
}
