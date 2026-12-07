import { canonicalMetadataTag, languageFromMetadata } from "@/lib/language";

export function readingLanguage(...metadata: (string | null | undefined)[]) {
  for (const value of metadata) {
    const lang = canonicalMetadataTag(value) ?? languageFromMetadata(value);
    if (lang) return lang;
  }
  return document.documentElement.lang;
}
