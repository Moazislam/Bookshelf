import { create } from "zustand";
import type { Anchor, Bookmark, Document, Highlight, HighlightColor, NamedHighlightColor } from "@/types";
import type { PDFDocumentProxy } from "@/services/pdf";
import type { ReadAloudPage } from "@/features/readAloud/playback";
import type { PageSlide } from "./engines/epubSlide";

export interface TocItem {
  label: string;
  locator: string | null;
  children: TocItem[];
}

export interface ReaderLocation {
  locator: string; // persisted position
  /** Live DOCX body paragraph. Progress and bookmarks keep the scroll fraction. */
  paragraphLocator?: string;
  /** The rendered paragraphs still support navigation but cannot address indexed text. */
  paragraphIndexMismatch?: boolean;
  /** Live EPUB spine item. The persisted locator remains a CFI. */
  sectionHref?: string;
  progress: number; // 0..1
  label: string; // "Page 12 of 300" / chapter name
  page?: number; // 1-based page when meaningful
  total?: number;
  /** Key used for "pages read" statistics (distinct values per session). */
  readKey?: string;
}

export interface PendingSelection {
  text: string;
  range?: Range;
  anchor: Anchor;
  locator: string;
  label: string | null;
  sortKey: number;
  rect: { x: number; y: number; w: number; h: number }; // viewport coords
}

export interface ReaderReadAloud {
  getCurrentPage: (signal: AbortSignal) => Promise<ReadAloudPage | null>;
  loadNextPage?: (signal: AbortSignal) => Promise<ReadAloudPage | null>;
  loadPreviousPage?: (signal: AbortSignal) => Promise<ReadAloudPage | null>;
  getSelection: (selection: PendingSelection) => ReadAloudPage;
  highlight: (page: ReadAloudPage, start: number, end: number) => void;
  clearHighlight: () => void;
}

/** Imperative API each format engine registers with the shell. */
export interface ReaderEngine {
  goTo: (locator: string) => void;
  goToHighlight: (h: Highlight) => void;
  next: () => void;
  prev: () => void;
  clearSelection?: () => void;
  zoom?: (dir: 1 | -1 | 0) => void;
  /** Jump to a 1-based page (or EPUB location) as reported in `location.page`. Enables the page scrubber. */
  goToPage?: (page: number) => void;
  find?: (query?: string, locator?: string) => void;
  history?: { back?: () => void; forward?: () => void };
  rotate?: (direction: 1 | -1) => void;
  /** Symmetric trim per side, in whole percent, across this PDF. */
  detectMargin?: (signal: AbortSignal, onProgress: (done: number, total: number) => void) => Promise<number>;
  print?: () => void;
  readAloud?: ReaderReadAloud;
  /** A page drag that follows the finger (paged EPUB). */
  swipe?: PageSlide;
  /** Current position as a bookmark locator + label. */
  bookmarkTarget: () => { locator: string; label: string; sortKey: number } | null;
}

interface ReaderState {
  doc: Document | null;
  highlights: Highlight[];
  bookmarks: Bookmark[];
  toc: TocItem[];
  location: ReaderLocation | null;
  selection: PendingSelection | null;
  activeHighlight: { id: string; rect: PendingSelection["rect"] } | null;
  engine: ReaderEngine | null;
  pdf: PDFDocumentProxy | null;
  findQuery: string;
  /** The open book was finished just now, and its card has not been closed. */
  finished: boolean;
  lastColor: HighlightColor;
  reset: (doc: Document | null) => void;
  set: (p: Partial<ReaderState>) => void;
}

export const useReader = create<ReaderState>((set) => ({
  doc: null,
  highlights: [],
  bookmarks: [],
  toc: [],
  location: null,
  selection: null,
  activeHighlight: null,
  engine: null,
  pdf: null,
  findQuery: "",
  finished: false,
  lastColor: "yellow",
  reset: (doc) =>
    set({
      doc,
      highlights: [],
      bookmarks: [],
      toc: [],
      location: null,
      selection: null,
      activeHighlight: null,
      engine: null,
      pdf: null,
      findQuery: "",
      finished: false,
    }),
  set: (p) => set(p),
}));

export const HIGHLIGHT_COLORS: NamedHighlightColor[] = ["yellow", "green", "blue", "purple", "red"];

/** Solid swatch colours for UI chips (overlay colours live in CSS variables). */
export const HL_SWATCH: Record<NamedHighlightColor, string> = {
  yellow: "#f2c94c",
  green: "#6fbf73",
  blue: "#5b9bd5",
  purple: "#a77bd6",
  red: "#e06c6c",
};

export function isCustomColor(color: string): color is `#${string}` {
  return /^#[0-9a-f]{6}$/i.test(color);
}

/** Solid colour for a chip or swatch. */
export function swatchOf(color: HighlightColor): string {
  return isCustomColor(color) ? color : (HL_SWATCH[color] ?? HL_SWATCH.yellow);
}

/** Class that sets `--hl` on a highlight overlay; a custom colour also needs `hlVars`. */
export function hlClass(color: HighlightColor): string {
  return isCustomColor(color) ? "hl-custom" : `hl-${color}`;
}

export function hlVars(color: HighlightColor): Record<string, string> | undefined {
  return isCustomColor(color) ? { "--hl-custom": color } : undefined;
}

/** Applies a highlight colour to a mark the reader drew itself. */
export function paintMark(mark: HTMLElement, color: HighlightColor) {
  mark.classList.add(hlClass(color));
  if (isCustomColor(color)) mark.style.setProperty("--hl-custom", color);
}

export function quoteFrom(full: string, start: number, end: number) {
  return { exact: full.slice(start, end), prefix: full.slice(Math.max(0, start - 32), start), suffix: full.slice(end, end + 32) };
}

/** Find `quote` in `text`, preferring the occurrence closest to `hint` and matching context. */
export function locateQuote(text: string, quote: { exact: string; prefix: string; suffix: string }, hint = 0): number {
  if (!quote.exact) return -1;
  let best = -1;
  let bestScore = -Infinity;
  let i = text.indexOf(quote.exact);
  let guard = 0;
  while (i !== -1 && guard++ < 500) {
    let score = -Math.abs(i - hint) / 1000;
    if (quote.prefix && text.slice(Math.max(0, i - quote.prefix.length), i) === quote.prefix) score += 10;
    if (quote.suffix && text.slice(i + quote.exact.length, i + quote.exact.length + quote.suffix.length) === quote.suffix) score += 10;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
    i = text.indexOf(quote.exact, i + 1);
  }
  return best;
}
