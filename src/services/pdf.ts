import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { fileUrl } from "@/services/api";
import type { Document } from "@/types";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type PDFDocumentProxy = pdfjs.PDFDocumentProxy;
export type PDFPageProxy = pdfjs.PDFPageProxy;
export { pdfjs };

const INITIAL_CHUNK = 256 * 1024;
const SMALL_FILE = 6 * 1024 * 1024;

/**
 * Streams the PDF from the bookfile:// protocol using HTTP range requests, so
 * opening a 500 MB PDF only reads the bytes needed for the visible pages.
 */
class BookfileRangeTransport extends pdfjs.PDFDataRangeTransport {
  private readonly requestAbort?: AbortController;
  private readonly requestSignal?: AbortSignal;

  constructor(
    private url: string,
    length: number,
    initial: Uint8Array,
    signal?: AbortSignal,
  ) {
    super(length, initial);
    if (signal) {
      this.requestAbort = new AbortController();
      this.requestSignal = AbortSignal.any([signal, this.requestAbort.signal]);
    }
  }
  onFailure: (error: unknown) => void = console.error;
  requestDataRange(begin: number, end: number) {
    if (this.requestSignal?.aborted) return;
    fetch(this.url, { headers: { Range: `bytes=${begin}-${end - 1}` }, signal: this.requestSignal })
      .then((r) => {
        if (!r.ok) throw new Error(`Range request failed (${r.status})`);
        return r.arrayBuffer();
      })
      .then((buf) => {
        if (!this.requestSignal?.aborted) this.onDataRange(begin, new Uint8Array(buf));
      })
      .catch((e) => {
        if (!this.requestSignal?.aborted) this.onFailure(e);
      });
  }
  abort() {
    this.requestAbort?.abort();
  }
}

async function fetchRange(url: string, start: number, end: number, signal?: AbortSignal) {
  const r = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal });
  if (r.status === 410) throw new Error("The file has been moved or deleted.");
  if (!r.ok) throw new Error(`Could not read file (${r.status})`);
  return new Uint8Array(await r.arrayBuffer());
}

const common = {
  isEvalSupported: false,
  cMapUrl: "/pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  wasmUrl: "/pdfjs/wasm/",
  enableXfa: false,
};

async function waitForPdf(task: pdfjs.PDFDocumentLoadingTask, ready: Promise<PDFDocumentProxy>, signal?: AbortSignal) {
  if (!signal) return ready;
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const abort = () => rejectAbort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await Promise.race([ready, aborted]);
  } catch (error) {
    if (!task.destroyed) void task.destroy().catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function openPdf(
  doc: Pick<Document, "id" | "fileSize">,
  onFailure?: (error: unknown) => void,
  signal?: AbortSignal,
): Promise<PDFDocumentProxy> {
  signal?.throwIfAborted();
  const url = fileUrl.document(doc.id);
  if (doc.fileSize <= SMALL_FILE) {
    const r = await fetch(url, signal && { signal });
    if (r.status === 410) throw new Error("The file has been moved or deleted.");
    if (!r.ok) throw new Error(`Could not read file (${r.status})`);
    const data = new Uint8Array(await r.arrayBuffer());
    signal?.throwIfAborted();
    const task = pdfjs.getDocument({ data, ...common });
    return waitForPdf(task, task.promise, signal);
  }
  const initial = await fetchRange(url, 0, Math.min(INITIAL_CHUNK, doc.fileSize) - 1, signal);
  signal?.throwIfAborted();
  const transport = new BookfileRangeTransport(url, doc.fileSize, initial, signal);
  const task = pdfjs.getDocument({
    range: transport,
    rangeChunkSize: 512 * 1024,
    disableAutoFetch: true,
    disableStream: true,
    ...common,
  });
  let rejectRange!: (reason: unknown) => void;
  const failure = new Promise<never>((_, reject) => {
    rejectRange = reject;
  });
  transport.onFailure = (error) => {
    rejectRange(error);
    onFailure?.(error);
    if (!task.destroyed) void task.destroy().catch(() => {});
  };
  return waitForPdf(task, Promise.race([task.promise, failure]), signal);
}

/** Text of one page, with items joined the same way the text layer lays them out. */
export async function pageText(page: PDFPageProxy): Promise<string> {
  const content = await page.getTextContent();
  let out = "";
  for (const item of content.items) {
    if ("str" in item) {
      out += item.str;
      if (item.hasEOL) out += "\n";
    }
  }
  return out;
}

export function parsePdfDate(s: unknown): string | undefined {
  if (typeof s !== "string") return undefined;
  const m = /D:(\d{4})(\d{2})?(\d{2})?/.exec(s);
  if (!m) return undefined;
  return [m[1], m[2], m[3]].filter(Boolean).join("-");
}
