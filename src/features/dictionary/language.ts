import { countArabicLetters, languageFromTag } from "@/lib/language";

/** Languages with an offline dictionary pack (`dict-<code>`). */
export const DICTIONARY_LANGUAGES = ["en", "de", "fr", "ar"] as const;
export type DictionaryLanguage = (typeof DICTIONARY_LANGUAGES)[number];

export const DICTIONARY_LANGUAGE_NAMES: Record<DictionaryLanguage, string> = {
  en: "English",
  de: "German",
  fr: "French",
  ar: "Arabic",
};

const LETTER = /\p{L}/u;

/**
 * Arabic-script letters take precedence over metadata. Otherwise use a supported Latin-script
 * dictionary from the book's metadata, with English as the default.
 */
export function pickDictionaryLanguage(bookLanguage: string | null | undefined, word: string): DictionaryLanguage {
  if (countArabicLetters(word) > 0) return "ar";
  const book = languageFromTag(bookLanguage);
  return book && book !== "ar" ? book : "en";
}

/** The word to define when a selection is exactly one word, otherwise null. */
export function singleWord(text: string): string | null {
  const word = text.trim();
  if (!word || word.length > 48 || /\s/u.test(word) || !LETTER.test(word)) return null;
  return word;
}
