import { useSettings } from "@/stores/settings";

interface ReadingDirectionInput {
  format?: string;
  /** The direction epub.js put on its container from the book's page-progression-direction. */
  epubDir?: string | null;
  pdfRtl?: boolean;
  pdfSpread?: boolean;
  pdfLayout?: string;
  presenting?: boolean;
}

/** True when the next page sits on the left, so the arrow keys should mirror. */
export function isRtlReading({ format, epubDir, pdfRtl, pdfSpread, pdfLayout, presenting }: ReadingDirectionInput) {
  if (format === "epub") return epubDir === "rtl";
  // The PDF setting only mirrors paged two-page spreads; single pages and presentation keep the usual order.
  if (format === "pdf") return !!pdfRtl && !!pdfSpread && !presenting && pdfLayout !== "continuous";
  return false;
}

/** The reading direction at this moment, for a key press or a swipe. */
export function readingRtlNow(format: string | undefined, surface: Element | null | undefined, presenting: boolean) {
  const v = useSettings.getState().values;
  return isRtlReading({
    format,
    epubDir: surface?.querySelector(".epub-container")?.getAttribute("dir"),
    pdfRtl: v["reading.pdfRightToLeft"],
    pdfSpread: v["reading.pdfSpread"],
    pdfLayout: v["reading.pdfLayout"],
    presenting,
  });
}

/** Left and Right arrows turn the page toward the side the book continues on. */
export function arrowTurn(key: string, rtl: boolean): "next" | "prev" | undefined {
  if (key === "ArrowRight") return rtl ? "prev" : "next";
  if (key === "ArrowLeft") return rtl ? "next" : "prev";
  return undefined;
}
