import type { DocFormat } from "@/types";
import type { ReaderLocation, TocItem } from "./store";

interface Chapter {
  label: string;
  locator: string;
  depth: number;
  offset: number | null;
}

export function usesHeadingOffsets(format: DocFormat) {
  return format === "docx" || format === "md" || format === "txt";
}

function headingOffset(format: DocFormat, locator: string): number | null {
  const match = format === "docx" ? /^p(\d+)(?:@(?:\d+(?:\.\d*)?|\.\d+))?$/.exec(locator) : /^c?(\d+)$/.exec(locator);
  const offset = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(offset) ? offset : null;
}

/** Prepare once per TOC so scrolling only needs to compare numeric offsets. */
export function flattenChapters(format: DocFormat, items: TocItem[]): Chapter[] {
  const chapters: Chapter[] = [];
  const byOffset = usesHeadingOffsets(format);
  const visit = (item: TocItem, depth: number) => {
    const label = item.label.trim();
    const locator = item.locator?.trim();
    if (label && locator) {
      const offset = byOffset ? headingOffset(format, locator) : null;
      if (!byOffset || offset !== null) chapters.push({ label, locator, depth, offset });
    }
    for (const child of item.children) visit(child, depth + 1);
  };
  for (const item of items) visit(item, 0);
  if (byOffset) chapters.sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  return chapters;
}

/** A DOCX scroll fraction cannot identify a paragraph in the text index. */
export function sectionLocator(format: DocFormat, location: ReaderLocation | null): string | null {
  if (!location) return null;
  if (format === "epub") return location.sectionHref?.trim() || location.locator.trim() || null;
  const locator = (format === "docx" ? (location.paragraphLocator ?? location.locator) : location.locator).trim();
  return headingOffset(format, locator) === null ? null : locator;
}

export function headingIndexAt(format: DocFormat, chapters: Chapter[], locator: string | null): number {
  const offset = locator ? headingOffset(format, locator) : null;
  if (offset === null) return -1;
  return chapters.findLastIndex((chapter) => chapter.offset !== null && chapter.offset <= offset);
}
