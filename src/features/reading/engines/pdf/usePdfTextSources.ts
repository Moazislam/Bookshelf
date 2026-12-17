import { useMemo } from "react";
import { api } from "@/services/api";
import { useOcr } from "@/services/ocr";
import type { PDFDocumentProxy } from "@/services/pdf";
import { useLibrary } from "@/stores/library";
import type { Document, OcrLine } from "@/types";
import { createIndexedPageFindText } from "./findMatches";

const OCR_CACHE_PAGES = 64;

export type PdfOcrLineLoader = (page: number) => Promise<OcrLine[]>;
export type PdfIndexedTextLoader = (page: number) => Promise<ReturnType<typeof createIndexedPageFindText> | undefined>;

function createOcrPageLoader(id: string, hasIndexedOcr: boolean): PdfOcrLineLoader {
  const pages = new Map<number, Promise<OcrLine[]>>();
  let hasLines = hasIndexedOcr ? Promise.resolve(true) : undefined;
  return (page) => {
    const cached = pages.get(page);
    if (cached) return cached;
    const oldest = pages.keys().next();
    if (pages.size >= OCR_CACHE_PAGES && !oldest.done) pages.delete(oldest.value);
    // A stopped first OCR run can leave boxes before the source is marked "ocr".
    hasLines ??= api.hasOcrLines(id).catch((error) => {
      hasLines = undefined;
      throw error;
    });
    const request = hasLines
      .then((available) => (available ? api.getOcrLines(id, page) : []))
      .catch((error) => {
        if (pages.get(page) === request) pages.delete(page);
        throw error;
      });
    pages.set(page, request);
    return request;
  };
}

function createIndexedTextLoader(id: string): PdfIndexedTextLoader {
  let pages: Promise<Map<string, ReturnType<typeof createIndexedPageFindText>>> | undefined;
  return async (page) => {
    pages ??= api
      .getIndexedPdfText(id)
      .then((rows) => new Map(rows.map(([locator, text]) => [locator, createIndexedPageFindText(text)])))
      .catch((error) => {
        pages = undefined;
        throw error;
      });
    return (await pages).get(String(page));
  };
}

export function usePdfTextSources(pdf: PDFDocumentProxy | null, doc: Document) {
  const { id, textIndexed, textSource } = useLibrary((s) => s.byId[doc.id] ?? doc);
  const ocrRunning = useOcr((s) => !!s.jobs[id]);
  // Rendering and Find share requests until the PDF changes or OCR is run again.
  const readOcrLines = useMemo(
    () =>
      pdf && !ocrRunning && (textSource === "ocr" || textSource === "none") ? createOcrPageLoader(id, textSource === "ocr") : undefined,
    [pdf, id, textSource, ocrRunning],
  );
  // Partial OCR runs can leave searchable rows before updating the document's index flags.
  const readIndexedText = useMemo(
    () => (pdf && !ocrRunning ? createIndexedTextLoader(id) : undefined),
    [pdf, id, textIndexed, textSource, ocrRunning],
  );
  return { readOcrLines, readIndexedText };
}
