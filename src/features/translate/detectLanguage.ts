/**
 * Picks the From language for a selection: the reader's earlier choice for this book, else
 * the book's language metadata when the text's script agrees, else a guess from the text.
 */
import { languageFromMetadata, pickTextLanguage } from "@/lib/language";
import { isLang, type Lang } from "./translator";

export function pickFrom({ saved, metadata, text }: { saved?: unknown; metadata?: string | null; text: string }): Lang {
  const choice = isLang(saved) ? saved : languageFromMetadata(metadata);
  return pickTextLanguage(text, choice);
}

/** Into English by default; from English, into the last target the reader used. */
export function pickTo(from: Lang, saved?: unknown, last?: unknown): Lang {
  if (isLang(saved) && saved !== from) return saved;
  if (from !== "en") return "en";
  return isLang(last) && last !== "en" ? last : "de";
}
