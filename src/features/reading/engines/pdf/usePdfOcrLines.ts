import { useMemo } from "react";
import { api } from "@/services/api";
import { useOcr } from "@/services/ocr";
import type { PDFDocumentProxy } from "@/services/pdf";
import { useLibrary } from "@/stores/library";
import type { Document, OcrLine } from "@/types";

const OCR_CACHE_PAGES = 64;

export type PdfOcrLineLoader = (page: number) => Promise<OcrLine[]>;

function createOcrPageLoader(id: string): PdfOcrLineLoader {
  const pages = new Map<number, Promise<OcrLine[]>>();
  return (page) => {
    const cached = pages.get(page);
    if (cached) return cached;
    const oldest = pages.keys().next();
    if (pages.size >= OCR_CACHE_PAGES && !oldest.done) pages.delete(oldest.value);
    const request = api.getOcrLines(id, page).catch((error) => {
      if (pages.get(page) === request) pages.delete(page);
      throw error;
    });
    pages.set(page, request);
    return request;
  };
}

export function usePdfOcrLines(pdf: PDFDocumentProxy | null, doc: Document) {
  const ocrId = useLibrary((s) => (s.byId[doc.id] ?? doc).textSource === "ocr" ? doc.id : null);
  const ocrRunning = useOcr((s) => ocrId !== null && !!s.jobs[ocrId]);
  // Rendering and Find share requests until the PDF changes or OCR is run again.
  return useMemo(() => pdf && ocrId && !ocrRunning ? createOcrPageLoader(ocrId) : undefined, [pdf, ocrId, ocrRunning]);
}
