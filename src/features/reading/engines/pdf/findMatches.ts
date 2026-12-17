import type { OcrLine } from "@/types";
import { sortOcrLines } from "./ocrTextLayer";

interface TextItem {
  str: string;
  hasEOL: boolean;
}

interface TextRun {
  item: number;
  start: number;
  length: number;
}

interface NormalizedText {
  value: string;
  changes?: { start: number; end: number; originalStart: number; originalEnd: number }[];
}

export interface PdfFindPosition {
  item: number;
  offset: number;
}

export interface PdfFindMatch {
  page: number;
  start: PdfFindPosition;
  end: PdfFindPosition;
  unpositioned?: true;
}

interface PageText {
  text: string;
  runs: TextRun[];
  normalized: { sensitive?: NormalizedText; insensitive?: NormalizedText };
  unpositioned?: true;
}

interface FindOptions {
  matchCase: boolean;
  wholeWord: boolean;
}

export function createPageFindText(items: readonly (TextItem | { type: string })[]): PageText {
  let text = "";
  const runs: TextRun[] = [];
  let index = 0;
  for (const item of items) {
    if (!("str" in item)) continue;
    if (item.str) runs.push({ item: index, start: text.length, length: item.str.length });
    text += item.str;
    if (item.hasEOL) text += " ";
    index++;
  }
  return { text, runs, normalized: {} };
}

export function createOcrPageFindText(lines: readonly OcrLine[]): PageText {
  // Each sorted fragment has one rendered span. Separators are searchable as spaces.
  return createPageFindText(sortOcrLines(lines).map(({ text }) => ({ str: text, hasEOL: true })));
}

export function createIndexedPageFindText(text: string): PageText {
  return { ...createPageFindText([{ str: text, hasEOL: false }]), unpositioned: true };
}

export function findMatchesInPageOrder(pages: ReadonlyMap<number, readonly PdfFindMatch[]>) {
  return [...pages.keys()].sort((a, b) => a - b).flatMap((page) => pages.get(page) ?? []);
}

function normalize(text: string, matchCase: boolean): NormalizedText {
  if (/^[\x20-\x7e]*$/.test(text) && !text.includes("  ")) return { value: matchCase ? text : text.toLowerCase() };

  let value = "";
  const changes: NonNullable<NormalizedText["changes"]> = [];
  // Keep an offset map only where normalization changes the character count.
  for (const match of text.matchAll(/\s+|[^\s\p{M}]\p{M}*|\p{M}+/gu)) {
    const segment = match[0];
    let folded = /^\s/.test(segment) ? " " : segment.normalize("NFKD").replace(/\p{M}/gu, "");
    if (!matchCase) folded = folded.toLowerCase().replace(/ς/g, "σ");
    if (folded.length !== segment.length) {
      changes.push({
        start: value.length,
        end: value.length + folded.length,
        originalStart: match.index,
        originalEnd: match.index + segment.length,
      });
    }
    value += folded;
  }
  return { value, changes };
}

export function prepareFindQuery(query: string, options: FindOptions) {
  return { ...options, value: normalize(query, options.matchCase).value.trim() };
}

function wordCharacter(codePoint: number | undefined) {
  return codePoint !== undefined && /[\p{L}\p{N}\p{M}\p{Pc}]/u.test(String.fromCodePoint(codePoint));
}

function previousCodePoint(value: string, index: number) {
  const unit = value.charCodeAt(index - 1);
  return value.codePointAt(index - (unit >= 0xdc00 && unit <= 0xdfff ? 2 : 1));
}

function originalOffset(changes: NormalizedText["changes"], index: number, end: boolean) {
  if (!changes?.length) return index + Number(end);
  let low = -1;
  let high = changes.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (changes[mid].start <= index) low = mid;
    else high = mid - 1;
  }
  const change = changes[low];
  if (!change) return index + Number(end);
  if (index < change.end) return end ? change.originalEnd : change.originalStart;
  return index + change.originalEnd - change.end + Number(end);
}

function textPosition(runs: readonly TextRun[], offset: number, end: boolean): PdfFindPosition {
  let low = 0;
  let high = runs.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (runs[mid].start <= offset - Number(end)) low = mid;
    else high = mid - 1;
  }
  const run = runs[low];
  return { item: run.item, offset: Math.min(run.length, offset - run.start) };
}

export function findPageMatches(source: PageText, page: number, query: ReturnType<typeof prepareFindQuery>): PdfFindMatch[] {
  if (!query.value || !source.runs.length) return [];
  const key = query.matchCase ? "sensitive" : "insensitive";
  const { value, changes } = (source.normalized[key] ??= normalize(source.text, query.matchCase));
  const matches: PdfFindMatch[] = [];
  let index = value.indexOf(query.value);
  while (index !== -1) {
    const end = index + query.value.length;
    if (!query.wholeWord || (!wordCharacter(previousCodePoint(value, index)) && !wordCharacter(value.codePointAt(end)))) {
      const startOffset = originalOffset(changes, index, false);
      const endOffset = originalOffset(changes, end - 1, true);
      const match: PdfFindMatch = {
        page,
        start: textPosition(source.runs, startOffset, false),
        end: textPosition(source.runs, endOffset, true),
      };
      if (source.unpositioned) match.unpositioned = true;
      matches.push(match);
      // A ligature occupies one printed glyph even when it expands to several letters.
      while (index + 1 < value.length && originalOffset(changes, index + 1, false) === startOffset) index++;
      index = value.indexOf(query.value, Math.max(index + 1, end));
    } else index = value.indexOf(query.value, index + 1);
  }
  return matches;
}
