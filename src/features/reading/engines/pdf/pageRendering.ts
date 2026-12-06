import { pdfjs, type PDFPageProxy } from "@/services/pdf";
import type { Bounds } from "./zoomMath";

export interface PdfPageColors {
  background: string;
  foreground: string;
}

export function cappedOutputScale(width: number, height: number, dpr: number, pixels: number, side: number) {
  return Math.min(dpr, side / width, side / height, Math.sqrt(pixels / (width * height)));
}

export function bitmapDimension(length: number, outputScale: number) {
  // Ignore roundoff on the dimensions of a base bitmap reused across zooms.
  return Math.max(1, Math.floor(length * outputScale + 1e-7));
}

export function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.style.opacity = "0";
  canvas.width = 0;
  canvas.height = 0;
}

interface RenderOptions {
  page: PDFPageProxy;
  viewport: ReturnType<PDFPageProxy["getViewport"]>;
  canvas: HTMLCanvasElement;
  outputScale: number;
  colors?: PdfPageColors;
  region?: Bounds;
  recordOperations?: boolean;
  signal: AbortSignal;
}

export async function renderCanvas({ page, viewport, canvas, outputScale, colors, region, recordOperations, signal }: RenderOptions) {
  if (signal.aborted) return;
  canvas.width = bitmapDimension(region?.width ?? viewport.width, outputScale);
  canvas.height = bitmapDimension(region?.height ?? viewport.height, outputScale);
  const canvasContext = canvas.getContext("2d", { alpha: false });
  if (!canvasContext) throw new Error("Could not allocate a PDF canvas");

  // pdf.js records normalized operation bounds on the base pass, so a detail
  // pass can skip unrelated drawing commands on dense maps and posters.
  const bounds = page.recordedBBoxes;
  let operationsFilter: ((index: number) => boolean) | undefined;
  if (bounds && region) {
    const left = region.x / viewport.width;
    const top = region.y / viewport.height;
    const right = (region.x + region.width) / viewport.width;
    const bottom = (region.y + region.height) / viewport.height;
    operationsFilter = (index) => !bounds.isEmpty(index) && bounds.minX(index) <= right &&
      bounds.maxX(index) >= left && bounds.minY(index) <= bottom && bounds.maxY(index) >= top;
  }
  const task = page.render({
    canvas,
    canvasContext,
    viewport,
    transform: [outputScale, 0, 0, outputScale, -(region?.x ?? 0) * outputScale, -(region?.y ?? 0) * outputScale],
    pageColors: colors,
    recordOperations,
    operationsFilter,
  });
  const cancel = () => task.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await task.promise;
  } catch (error) {
    if (!(error instanceof pdfjs.RenderingCancelledException) || !signal.aborted) throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
