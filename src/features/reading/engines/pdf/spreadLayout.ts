import type { ZoomMode } from "./zoomMath";

type PageSize = { w: number; h: number };
type SizeOf = (page: number) => PageSize;

export function createPdfRows(numPages: number, spread: boolean, cover: boolean, rtl: boolean) {
  const separateCover = spread && cover ? 1 : 0;
  const rowLength = spread ? 2 : 1;
  const count = separateCover && numPages
    ? 1 + Math.ceil((numPages - 1) / rowLength)
    : Math.ceil(numPages / rowLength);

  return {
    count,
    rowOf(page: number) {
      return page <= separateCover ? 0 : separateCover + Math.floor((page - 1 - separateCover) / rowLength);
    },
    pagesAt(row: number): number[] {
      if (row < 0 || row >= count) return [];
      if (separateCover && row === 0) return [1];

      const first = 1 + separateCover + (row - separateCover) * rowLength;
      if (!spread || first === numPages) return [first];
      return rtl ? [first + 1, first] : [first, first + 1];
    },
  };
}

export function getPdfRowSize(pages: number[], sizeOf: SizeOf): PageSize {
  let w = 0;
  let h = 0;
  for (const page of pages) {
    const size = sizeOf(page);
    w += size.w;
    h = Math.max(h, size.h);
  }
  return { w, h };
}

export function getPdfRowSizes(rows: ReturnType<typeof createPdfRows>, knownPages: Iterable<number>, sizeOf: SizeOf) {
  const sizes = new Map<number, PageSize>();
  if (!rows.count) return sizes;

  // The first and last rows can be singletons. Every unmeasured interior row
  // uses the same default page size, so only one of those rows needs measuring.
  const candidates = new Set([0, rows.count - 1]);
  for (const page of knownPages) candidates.add(rows.rowOf(page));
  let defaultRow = 1;
  while (defaultRow < rows.count - 1 && candidates.has(defaultRow)) defaultRow++;
  if (defaultRow < rows.count - 1) candidates.add(defaultRow);

  for (const row of candidates) {
    const pages = rows.pagesAt(row);
    const size = getPdfRowSize(pages, sizeOf);
    const largest = sizes.get(pages.length);
    sizes.set(pages.length, { w: Math.max(largest?.w ?? 0, size.w), h: Math.max(largest?.h ?? 0, size.h) });
  }
  return sizes;
}

export function getPdfRowGeometry(pages: number[], sizeOf: SizeOf, scale: number, gap: number, contentWidth: number) {
  const size = getPdfRowSize(pages, sizeOf);
  const w = size.w * scale + Math.max(0, pages.length - 1) * gap;
  const h = size.h * scale;
  let x = (contentWidth - w) / 2;
  const frames = pages.map((page) => {
    const size = sizeOf(page);
    const frame = { page, x, w: size.w * scale, h: size.h * scale };
    x += frame.w + gap;
    return frame;
  });
  return { w, h, pages: frames };
}

export function getFitScale(size: PageSize, pageCount: number, width: number, height: number, padding: number, gap: number, mode: Exclude<ZoomMode, number>) {
  const fitWidth = (width - 2 * padding - Math.max(0, pageCount - 1) * gap) / size.w;
  return mode === "fit-width" ? fitWidth : Math.min(fitWidth, (height - 2 * padding) / size.h);
}
