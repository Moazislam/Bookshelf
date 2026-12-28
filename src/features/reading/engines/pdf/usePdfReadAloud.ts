import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import type { PDFDocumentProxy } from "@/services/pdf";
import type { ReaderReadAloud } from "../../store";
import { createDomReadAloudPage, readAloudSelection, useReadAloudHighlight, waitForReadAloudElement } from "../readAloudSource";
import { readPageText } from "./usePdfFind";
import type { PdfOcrLineLoader } from "./usePdfTextSources";

interface PdfSource {
  pdf: PDFDocumentProxy | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  language: string | null;
  currentPage: () => number;
  openPage: (page: number) => void;
  readOcrLines?: PdfOcrLineLoader;
}

export function usePdfReadAloud(source: PdfSource): ReaderReadAloud {
  const latest = useRef(source);
  useLayoutEffect(() => {
    latest.current = source;
  });
  const highlight = useReadAloudHighlight();

  return useMemo(() => {
    let readingPage = 1;
    const load = async (page: number, direction: -1 | 1, fromViewport: boolean, signal: AbortSignal) => {
      const { pdf, scrollRef, language, readOcrLines } = latest.current;
      const viewport = scrollRef.current;
      if (!pdf || !viewport) return null;

      for (let number = page; number >= 1 && number <= pdf.numPages && !signal.aborted; number += direction) {
        const ready = () => viewport.querySelector(`[data-pdf-page="${number}"] .textLayer[data-read-aloud-ready]`);
        const startVisible = fromViewport && number === page;
        const mounted = ready();
        if (
          mounted
            ? !mounted.textContent?.trim()
            : !(await readPageText(pdf, number, readOcrLines, undefined, signal).catch(() => null))?.text.trim()
        )
          continue;
        if (signal.aborted || !viewport.isConnected) return null;

        // Navigate only once we have text. Image-only pages may be numerous.
        if (!startVisible) latest.current.openPage(number);
        const layer = await waitForReadAloudElement(viewport, ready, signal);
        if (signal.aborted) return null;
        if (!layer) continue;

        const result = createDomReadAloudPage({
          roots: () => {
            const layer = ready();
            return layer ? [layer] : [];
          },
          viewport,
          language,
          pdf: true,
          startVisible,
        });
        if (!result) continue;
        readingPage = number;
        return result;
      }
      return null;
    };

    return {
      ...highlight,
      getCurrentPage: (signal) => load(latest.current.currentPage(), 1, true, signal),
      loadNextPage: (signal) => load(readingPage + 1, 1, false, signal),
      loadPreviousPage: (signal) => load(readingPage - 1, -1, false, signal),
      getSelection: (selection) => {
        const { scrollRef, language } = latest.current;
        const viewport = scrollRef.current;
        const range = selection.range;
        if (!viewport || !range) return { text: selection.text, language };
        const pages = [...viewport.querySelectorAll<HTMLElement>("[data-pdf-page]")]
          .filter((page) => {
            const layer = page.querySelector(".textLayer");
            return layer && range.intersectsNode(layer);
          })
          .map((page) => page.dataset.pdfPage);
        return readAloudSelection(selection, {
          roots: () =>
            pages.flatMap((page) => {
              const layer = viewport.querySelector(`[data-pdf-page="${page}"] .textLayer`);
              return layer ? [layer] : [];
            }),
          viewport,
          language,
          pdf: true,
        });
      },
    };
  }, [highlight]);
}
