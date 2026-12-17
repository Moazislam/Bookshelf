import { pdfjs, type PDFPageProxy } from "@/services/pdf";
import { rotatePdfRect } from "./rotation";
import type { Bounds } from "./zoomMath";

const operationRotations = new WeakMap<object, number>();

export interface PdfPageColors {
  background: string;
  foreground: string;
}

export function bitmapKey(page: number, colors: PdfPageColors | undefined, rotation: number) {
  return JSON.stringify([page, colors, rotation]);
}

export function previewOutputScale(width: number, height: number, mobile: boolean) {
  return cappedOutputScale(width, height, 1, mobile ? 550_000 : 1_500_000, 2048);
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
  const recordedRotation = bounds ? operationRotations.get(bounds) : undefined;
  let operationsFilter: ((index: number) => boolean) | undefined;
  if (bounds && region && recordedRotation !== undefined) {
    // The index belongs to the orientation of the base pass that recorded it.
    const { x, y, w, h } = rotatePdfRect(
      {
        x: region.x / viewport.width,
        y: region.y / viewport.height,
        w: region.width / viewport.width,
        h: region.height / viewport.height,
      },
      recordedRotation - viewport.rotation,
    );
    operationsFilter = (index) =>
      !bounds.isEmpty(index) &&
      bounds.minX(index) <= x + w &&
      bounds.maxX(index) >= x &&
      bounds.minY(index) <= y + h &&
      bounds.maxY(index) >= y;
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
    if (recordOperations && !bounds && page.recordedBBoxes) {
      operationRotations.set(page.recordedBBoxes, viewport.rotation);
    }
  } catch (error) {
    // pdf.js can expose a partially recorded index when the base pass is canceled.
    if (recordOperations && !bounds && page.recordedBBoxes && !operationRotations.has(page.recordedBBoxes)) {
      page.recordedBBoxes = null;
    }
    if (!(error instanceof pdfjs.RenderingCancelledException) || !signal.aborted) throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
