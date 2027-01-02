import { chapterAtPage } from "@/features/reading/PageScrubber";
import { flattenChapters, headingIndexAt, sectionLocator } from "@/features/reading/chapterNavigation";
import type { ReaderLocation, TocItem } from "@/features/reading/store";
import type { Document } from "@/types";

export interface TextRangeSpec {
  title: string | null;
  fromLocator: string | null;
  toLocator: string | null;
}

type RangeDocument = Pick<Document, "format"> & Partial<Pick<Document, "pageCount">>;
const unavailable: TextRangeSpec = { title: null, fromLocator: null, toLocator: null };

function meaningfulLabel(label?: string | null): string | null {
  const trimmed = label?.trim();
  if (!trimmed || /^\d+%$/.test(trimmed)) return null;
  return trimmed;
}

function indexedLocator(doc: RangeDocument, location: ReaderLocation) {
  if (doc.format === "docx" && location.paragraphIndexMismatch) return null;
  return sectionLocator(doc.format, location);
}

function currentPage(doc: RangeDocument, location: ReaderLocation): number | null {
  const match = /^(\d+)(?:@(?:\d+(?:\.\d*)?|\.\d+))?$/.exec(location.locator.trim());
  const page = location.page ?? (match ? Number(match[1]) : NaN);
  if (!Number.isSafeInteger(page) || page < 1) return null;
  const total = location.total ?? doc.pageCount;
  return total && page > total ? null : page;
}

/** Resolve the active chapter or section range [fromLocator, toLocator) for the reader's current position. */
export function resolveCurrentChapter(
  doc: Pick<Document, "format" | "pageCount">,
  toc: TocItem[],
  location: ReaderLocation | null,
): TextRangeSpec {
  if (!location) return unavailable;
  const chapters = flattenChapters(doc.format, toc);

  if (doc.format === "pdf" || doc.format === "cbz" || doc.format === "pptx") {
    const page = currentPage(doc, location);
    if (page === null) return unavailable;
    if (chapters.length && doc.format === "pdf") {
      const active = chapterAtPage(toc, page);
      if (active) {
        const numeric = chapters
          .map((c) => ({ label: c.label, page: Number(c.locator) }))
          .filter((c) => Number.isInteger(c.page) && c.page >= 1)
          .sort((a, b) => a.page - b.page);
        const next = numeric.find((c) => c.page > active.page);
        return {
          title: active.label,
          fromLocator: String(active.page),
          toLocator: next ? String(next.page) : null,
        };
      }
    }
    // No TOC: summarize a 5-page local window starting at the current page
    const total = location.total ?? doc.pageCount;
    const end = total ? Math.min(total + 1, page + 5) : page + 5;
    return {
      title: doc.format === "pptx" ? `Slides ${page}–${end - 1}` : `Pages ${page}–${end - 1}`,
      fromLocator: String(page),
      toLocator: String(end),
    };
  }

  const locator = indexedLocator(doc, location);
  if (!locator) return unavailable;
  if (doc.format === "epub") {
    if (chapters.length) {
      let idx = chapters.findIndex((c) => c.locator === locator);
      if (idx < 0 && location.sectionHref) {
        const href = locator.split("#")[0];
        idx = chapters.findIndex((c) => c.locator.split("#")[0] === href);
      } else if (idx < 0 && location.label) {
        idx = chapters.findIndex((c) => c.label.toLowerCase() === location.label.trim().toLowerCase());
      }
      if (idx >= 0) {
        const active = chapters[idx];
        const next = chapters.slice(idx + 1).find((c) => c.locator.split("#")[0] !== active.locator.split("#")[0]);
        return {
          title: active.label,
          fromLocator: active.locator,
          toLocator: next ? next.locator : null,
        };
      }
    }
  } else {
    const activeIdx = headingIndexAt(doc.format, chapters, locator);
    if (activeIdx >= 0) {
      return {
        title: chapters[activeIdx].label,
        fromLocator: chapters[activeIdx].locator,
        toLocator: chapters[activeIdx + 1]?.locator ?? null,
      };
    }
  }
  // Before the first heading or without a TOC, stay in the current indexed section.
  return { title: meaningfulLabel(location.label), fromLocator: locator, toLocator: locator };
}

/** Resolve just the active page/section for "summarize this page". */
export function resolveCurrentPageRange(doc: RangeDocument, location: ReaderLocation | null): TextRangeSpec {
  if (!location) return unavailable;
  if (doc.format === "pdf" || doc.format === "cbz" || doc.format === "pptx") {
    const page = currentPage(doc, location);
    if (page === null) return unavailable;
    return {
      title: doc.format === "pptx" ? `Slide ${page}` : `Page ${page}`,
      fromLocator: String(page),
      toLocator: String(page),
    };
  }
  const locator = indexedLocator(doc, location);
  return locator ? { title: meaningfulLabel(location.label), fromLocator: locator, toLocator: locator } : unavailable;
}

/** The index uses this upper bound to omit unread text, including partially read sections. */
export function resolveRecapRange(doc: RangeDocument, location: ReaderLocation | null): TextRangeSpec {
  if (!location) return unavailable;
  if (doc.format === "pdf" || doc.format === "cbz" || doc.format === "pptx") {
    const page = currentPage(doc, location);
    if (page === null) return unavailable;
    return {
      title: doc.format === "pptx" ? `Slides 1–${page}` : `Pages 1–${page}`,
      fromLocator: null,
      toLocator: String(page),
    };
  }
  const locator = indexedLocator(doc, location);
  if (!locator) return unavailable;
  const label = meaningfulLabel(location.label);
  return { title: label ? `Up to ${label}` : "So far", fromLocator: null, toLocator: locator };
}
