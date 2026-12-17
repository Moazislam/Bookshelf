export type TextLanguage = "en" | "de" | "fr" | "ar";

const TAG_LANGUAGES: Record<string, TextLanguage> = {
  en: "en",
  eng: "en",
  de: "de",
  deu: "de",
  ger: "de",
  fr: "fr",
  fra: "fr",
  fre: "fr",
  ar: "ar",
  ara: "ar",
};

const METADATA: Record<string, TextLanguage> = {
  ...TAG_LANGUAGES,
  english: "en",
  german: "de",
  deutsch: "de",
  french: "fr",
  français: "fr",
  francais: "fr",
  arabic: "ar",
  العربية: "ar",
  عربي: "ar",
};

export const normalizeLanguageTag = (tag: string) => tag.trim().toLowerCase().replaceAll("_", "-");
export const primaryLanguageTag = (tag: string) => normalizeLanguageTag(tag).split("-")[0];

/** The supported language of a BCP 47 or ISO 639 tag. */
export function languageFromTag(tag: string | null | undefined): TextLanguage | null {
  return tag ? (TAG_LANGUAGES[primaryLanguageTag(tag)] ?? null) : null;
}

function firstMetadataTag(metadata: string | null | undefined): string {
  return metadata?.trim().split(/[;,\s]+/)[0] ?? "";
}

/** Book metadata can contain language names or a list of tags. The first entry decides. */
export function languageFromMetadata(metadata: string | null | undefined): TextLanguage | null {
  const first = firstMetadataTag(metadata).toLowerCase();
  return METADATA[first] ?? METADATA[primaryLanguageTag(first)] ?? null;
}

/** The first metadata tag as a locale, preserving any region for locale matching. */
export function canonicalMetadataTag(metadata: string | null | undefined): string | undefined {
  const first = firstMetadataTag(metadata).replaceAll("_", "-");
  if (!first || !/^[a-z]{2,3}(?:-[a-z\d]+)*$/i.test(first) || /^(und|mul|mis|zxx)(?:-|$)/i.test(first)) return undefined;
  try {
    return Intl.getCanonicalLocales(first)[0];
  } catch {
    return undefined;
  }
}

export function countArabicLetters(text: string): number {
  return text.match(/(?=\p{L})\p{Script=Arabic}/gu)?.length ?? 0;
}

const LATIN = /[A-Za-zÀ-ɏ]/g;

/** Words common in one language and rare in the other two. Shared words ("in", "de"...) are left out. */
const STOP_WORDS: Record<Exclude<TextLanguage, "ar">, Set<string>> = {
  en: new Set(
    "the and of to is that it was for with as on are be this have not but by from they you he she which were his her their what would there been has will an".split(
      " ",
    ),
  ),
  de: new Set(
    "der die das und ist nicht ein eine zu den mit von sich auf für es dem im ich auch wie aber wird sind war nach bei noch nur oder wenn wir sie einer eines dass über".split(
      " ",
    ),
  ),
  fr: new Set(
    "le la les et est un une des du que qui pas pour dans au aux sur avec ce il elle nous vous sont mais cette ont été être par plus ses leur comme fait où".split(
      " ",
    ),
  ),
};

/** Guess a language from the text alone. Return null when the text gives no clear signal. */
export function guessLanguage(text: string): TextLanguage | null {
  const arabic = countArabicLetters(text);
  const latin = text.match(LATIN)?.length ?? 0;
  if (arabic > latin) return "ar";
  if (!latin) return null;
  const scores = { en: 0, de: 0, fr: 0 };
  for (const word of text.toLowerCase().match(/[a-zà-ÿœæß']+/g) ?? []) {
    const bare = word.replace(/^[ldjmnstcq]u?'/, ""); // l'homme, d'un, qu'il
    if (bare !== word) scores.fr += 1;
    for (const lang of ["en", "de", "fr"] as const) if (STOP_WORDS[lang].has(bare)) scores[lang] += 1;
  }
  scores.de += (text.match(/[äöüß]/gi)?.length ?? 0) * 0.5;
  scores.fr += (text.match(/[éèêàçùœ]/gi)?.length ?? 0) * 0.5;
  const ranked = (Object.entries(scores) as [TextLanguage, number][]).sort((a, b) => b[1] - a[1]);
  const [[best, top], [, second]] = ranked;
  return top >= 1 && top > second ? best : null;
}

const scriptOf = (language: TextLanguage) => (language === "ar" ? "arabic" : "latin");

/** Use the preferred language unless the text points to a different script. */
export function pickTextLanguage(text: string, preferred: TextLanguage | null): TextLanguage {
  const guess = guessLanguage(text);
  if (preferred && (!guess || scriptOf(guess) === scriptOf(preferred))) return preferred;
  return guess ?? "en";
}
