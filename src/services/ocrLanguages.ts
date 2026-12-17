/**
 * OCR languages. Recognition is PaddleOCR only, so the languages offered are the
 * ones a Paddle model pack covers. The packs themselves are downloaded and
 * managed by the backend (see `downloadOcrModels` in ocr.ts).
 */
import { delMany, keys } from "idb-keyval";

export interface OcrLanguage {
  code: string;
  name: string;
}

export const OCR_LANGUAGES: OcrLanguage[] = [
  { code: "eng", name: "English" },
  { code: "fra", name: "French" },
  { code: "deu", name: "German" },
  { code: "spa", name: "Spanish" },
  { code: "por", name: "Portuguese" },
  { code: "ita", name: "Italian" },
  { code: "rus", name: "Russian" },
  { code: "tur", name: "Turkish" },
  { code: "chi_sim", name: "Chinese (Simplified)" },
  { code: "ara", name: "Arabic" },
  { code: "urd", name: "Urdu" },
  { code: "fas", name: "Persian" },
];
export const DEFAULT_LANGUAGE = "eng";
export const languageName = (code: string) => OCR_LANGUAGES.find((l) => l.code === code)?.name ?? code;

// Keep these language codes in sync with src-tauri/src/ocr/models.rs.
const PADDLE_PACKS: ReadonlyMap<string, string> = new Map([
  ["eng", "core"],
  ["fra", "latin"],
  ["deu", "latin"],
  ["spa", "latin"],
  ["por", "latin"],
  ["ita", "latin"],
  ["rus", "cyrillic"],
  ["tur", "latin"],
  ["chi_sim", "core"],
  ["ara", "arabic"],
  ["urd", "arabic"],
  ["fas", "arabic"],
]);

export const isOcrLanguage = (code: unknown): code is string => typeof code === "string" && PADDLE_PACKS.has(code);

/** The packs a job needs (the detector is in core), or null when a language has no Paddle coverage. */
export function paddlePacksFor(langs: string[]): string[] | null {
  if (!langs.length) return null;
  const packs = new Set(["core"]);
  for (const lang of langs) {
    const pack = PADDLE_PACKS.get(lang);
    if (!pack) return null;
    packs.add(pack);
  }
  return [...packs];
}

// Older versions kept the previous engine's language models in IndexedDB under this prefix.
const LEGACY_CACHE_PREFIX = "bookshelf-ocr/";
const LEGACY_CACHE_FLAG = "ocr.legacyCacheRemoved";

/** Deletes the old language-model cache, once, so the disk space comes back. Touches nothing else. */
export async function removeLegacyOcrCache() {
  try {
    if (localStorage.getItem(LEGACY_CACHE_FLAG)) return;
    const stale = (await keys()).filter((key) => typeof key === "string" && key.startsWith(LEGACY_CACHE_PREFIX));
    if (stale.length) await delMany(stale);
    localStorage.setItem(LEGACY_CACHE_FLAG, "1");
  } catch (e) {
    console.warn("Could not remove the old OCR language cache", e);
  }
}
