/**
 * Picks the From language for a selection: the reader's earlier choice for this book, else
 * the book's language metadata when the text's script agrees, else a guess from the text.
 */
import { isLang, type Lang } from "./translator";
import { countArabicLetters } from "@/utils/unicode";

/** Language metadata spellings seen in EPUB/PDF/Office files: BCP 47, ISO 639-2, names. */
const METADATA: Record<string, Lang> = {
  en: "en", eng: "en", english: "en",
  de: "de", deu: "de", ger: "de", german: "de", deutsch: "de",
  fr: "fr", fra: "fr", fre: "fr", french: "fr", "français": "fr", francais: "fr",
  ar: "ar", ara: "ar", arabic: "ar", "العربية": "ar", "عربي": "ar",
};

export function languageFromMetadata(value: string | null | undefined): Lang | null {
  if (!value) return null;
  // "de-DE", "en_US", "fr-CA", "German; English": the first tag decides.
  const first = value.trim().toLowerCase().split(/[;,\s]+/)[0] ?? "";
  return METADATA[first] ?? METADATA[first.split(/[-_]/)[0]] ?? null;
}

const LATIN = /[A-Za-zÀ-ɏ]/g;

/** Words common in one language and rare in the other two. Shared words ("in", "de"...) are left out. */
const STOP_WORDS: Record<Exclude<Lang, "ar">, Set<string>> = {
  en: new Set("the and of to is that it was for with as on are be this have not but by from they you he she which were his her their what would there been has will an".split(" ")),
  de: new Set("der die das und ist nicht ein eine zu den mit von sich auf für es dem im ich auch wie aber wird sind war nach bei noch nur oder wenn wir sie einer eines dass über".split(" ")),
  fr: new Set("le la les et est un une des du que qui pas pour dans au aux sur avec ce il elle nous vous sont mais cette ont été être par plus ses leur comme fait où".split(" ")),
};

/** Guess a language from the text alone; null when the text gives no clear signal. */
export function guessLanguage(text: string): Lang | null {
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
  const ranked = (Object.entries(scores) as [Lang, number][]).sort((a, b) => b[1] - a[1]);
  const [[best, top], [, second]] = ranked;
  return top >= 1 && top > second ? best : null;
}

const scriptOf = (lang: Lang) => (lang === "ar" ? "arabic" : "latin");

export function pickFrom({ saved, metadata, text }: { saved?: unknown; metadata?: string | null; text: string }): Lang {
  const choice = isLang(saved) ? saved : languageFromMetadata(metadata);
  const guess = guessLanguage(text);
  // The saved choice or the metadata wins unless the text is in another script (an Arabic
  // quote in an English book). Stop words alone are too weak to overrule them.
  if (choice && (!guess || scriptOf(guess) === scriptOf(choice))) return choice;
  return guess ?? "en";
}

/** Into English by default; from English, into the last target the reader used. */
export function pickTo(from: Lang, saved?: unknown, last?: unknown): Lang {
  if (isLang(saved) && saved !== from) return saved;
  if (from !== "en") return "en";
  return isLang(last) && last !== "en" ? last : "de";
}
