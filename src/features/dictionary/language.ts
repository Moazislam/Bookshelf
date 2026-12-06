/** Languages with an offline dictionary pack (`dict-<code>`). */
export const DICTIONARY_LANGUAGES = ["en", "de", "fr", "ar"] as const;
export type DictionaryLanguage = (typeof DICTIONARY_LANGUAGES)[number];

export const DICTIONARY_LANGUAGE_NAMES: Record<DictionaryLanguage, string> = {
  en: "English",
  de: "German",
  fr: "French",
  ar: "Arabic",
};

const ARABIC_SCRIPT = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LETTER = /\p{L}/u;
const CODES: Record<string, DictionaryLanguage> = { eng: "en", deu: "de", ger: "de", fra: "fr", fre: "fr", ara: "ar" };

/** The first part of a BCP 47 or ISO 639 tag ("de-AT" -> "de"), if it names a dictionary language. */
function fromTag(tag: string | null | undefined): DictionaryLanguage | null {
  const primary = tag?.trim().toLowerCase().split(/[-_]/)[0];
  if (!primary) return null;
  return (DICTIONARY_LANGUAGES as readonly string[]).includes(primary) ? (primary as DictionaryLanguage) : CODES[primary] ?? null;
}

/**
 * Picks the dictionary for a word: the book's language metadata first, otherwise the Arabic
 * script, otherwise English. Arabic script always wins over a Latin-script book language and
 * Latin text in an Arabic book falls back to English, since the other pack could not know it.
 */
export function pickDictionaryLanguage(bookLanguage: string | null | undefined, word: string): DictionaryLanguage {
  const arabic = ARABIC_SCRIPT.test(word);
  if (arabic) return "ar";
  const book = fromTag(bookLanguage);
  return book && book !== "ar" ? book : "en";
}

/** The word to define when a selection is exactly one word, otherwise null. */
export function singleWord(text: string): string | null {
  const word = text.trim();
  if (!word || word.length > 48 || /\s/u.test(word) || !LETTER.test(word)) return null;
  return word;
}
