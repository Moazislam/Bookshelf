import { openPdf, type PDFDocumentProxy } from "@/services/pdf";
import type { Document } from "@/types";

/** Leave a 2% gutter around the outermost ink. A blank page is inconclusive. */
function measureSideMargin(data: Uint8ClampedArray, width: number, height: number) {
  let edge = width;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] > 150 && Math.min(data[i], data[i + 1], data[i + 2]) < 205) {
        edge = Math.min(edge, x, width - x - 1);
      }
    }
  }
  return edge === width ? null : Math.max(0, Math.min(20, Math.floor((edge * 100) / width) - 2));
}

export function sideMargin(data: Uint8ClampedArray, width: number, height: number) {
  return measureSideMargin(data, width, height) ?? 0;
}

// A trimmed page scrolls in its cropped width, while positions and annotations use
// fractions of the full page. Convert both ways so history jumps land where they left.
export function fullPageX(croppedX: number, trim: number) {
  return trim + croppedX * (1 - 2 * trim);
}

export function croppedOffset(fullX: number, trim: number, croppedWidth: number) {
  return ((fullX - trim) * croppedWidth) / (1 - 2 * trim);
}

type Progress = (done: number, total: number) => void;
type PdfFile = Pick<Document, "id" | "fileSize">;

// PDF.js can leave a page request pending after a failed range read. Unsubscribe
// at each step so a long document doesn't accumulate handlers on the signal.
async function interruptible<T>(pending: Promise<T>, signal: AbortSignal, cancel?: () => void) {
  let abort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => {
      reject(signal.reason);
      cancel?.();
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    return await Promise.race([pending, interrupted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function scan(doc: PdfFile, source: PDFDocumentProxy, job: AbortController, onProgress: Progress) {
  const { signal } = job;
  const total = source.numPages;
  onProgress(0, total);
  signal.throwIfAborted();
  const canvas = document.createElement("canvas");
  canvas.width = 400;
  canvas.height = 500;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Could not allocate a PDF canvas");

  // Own this proxy so page cleanup and transport failures cannot disturb the reader.
  const opening = openPdf(doc, (reason) => job.abort(reason), signal);
  let pdf: PDFDocumentProxy | undefined;
  try {
    pdf = await interruptible(opening, signal);
    if (!total || pdf.numPages !== total || pdf.fingerprints.join() !== source.fingerprints.join()) {
      throw new Error("The PDF changed while checking margins");
    }
    let trim: number | null = null;
    for (let n = 1; n <= total; n++) {
      signal.throwIfAborted();
      const page = await interruptible(pdf.getPage(n), signal);
      try {
        signal.throwIfAborted();
        // Map the full native viewport, including the PDF's own rotation, to
        // a fixed grid. Only the relative horizontal position of ink matters.
        const viewport = page.getViewport({ scale: 1 });
        if (!(viewport.width > 0 && viewport.height > 0 && Number.isFinite(viewport.width + viewport.height))) {
          throw new Error("Invalid PDF page size");
        }
        const { width, height } = canvas;
        const task = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
          transform: [width / viewport.width, 0, 0, height / viewport.height, 0, 0],
        });
        await interruptible(task.promise, signal, () => task.cancel());
        signal.throwIfAborted();
        const margin = measureSideMargin(ctx.getImageData(0, 0, width, height).data, width, height);
        if (margin !== null) trim = Math.min(trim ?? margin, margin);
      } finally {
        page.cleanup();
      }
      onProgress(n, total);
      if (trim === 0) break;
    }
    return trim ?? 0;
  } finally {
    canvas.width = canvas.height = 0;
    // A failed close must not replace the scan's result or its cancel reason.
    if (pdf) {
      try {
        await pdf.loadingTask.destroy();
      } catch {
        // Already closed or the worker is gone. Nothing else holds this copy.
      }
    } else void opening.then((late) => late.loadingTask.destroy()).catch(() => {});
  }
}

export function createMarginDetector(doc: PdfFile, source: PDFDocumentProxy) {
  let active: AbortController | undefined;
  return {
    cancel: () => active?.abort(),
    async detect(signal: AbortSignal, onProgress: Progress) {
      signal.throwIfAborted();
      if (source.loadingTask.destroyed) throw new DOMException("PDF closed", "AbortError");
      active?.abort();
      const job = new AbortController();
      active = job;
      const cancel = () => job.abort();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const result = await scan(doc, source, job, onProgress);
        job.signal.throwIfAborted();
        if (source.loadingTask.destroyed) throw new DOMException("PDF closed", "AbortError");
        return result;
      } finally {
        signal.removeEventListener("abort", cancel);
        if (active === job) active = undefined;
      }
    },
  };
}
