import { useLayoutEffect, useRef, type RefObject } from "react";
import type { PDFDocumentProxy } from "@/services/pdf";
import { releaseCanvas, renderCanvas, type PdfPageColors } from "./pageRendering";
import { bitmapPriority, type PdfRenderQueue, type PdfRenderTicket } from "./renderQueue";
import { normalizePdfRotation } from "./rotation";
import { detailRegion, type Bounds } from "./zoomMath";

const IDLE_MS = 150;
const MARGIN = 160;

function contains(outer: Bounds, inner: Bounds) {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

function alignToPixels(region: Bounds, dpr: number): Bounds {
  const left = Math.floor(region.x * dpr);
  const top = Math.floor(region.y * dpr);
  const right = Math.ceil((region.x + region.width) * dpr);
  const bottom = Math.ceil((region.y + region.height) * dpr);
  return { x: left / dpr, y: top / dpr, width: (right - left) / dpr, height: (bottom - top) / dpr };
}

interface DetailOptions {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  pageRef: RefObject<HTMLDivElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  scale: number;
  rotation: number;
  dpr: number;
  maxCanvasSide: number;
  baseW: number;
  baseH: number;
  colors?: PdfPageColors;
  priority: number | null;
  enabled: boolean;
  queue: PdfRenderQueue;
}

export function usePdfDetail({
  pdf,
  pageNumber,
  pageRef,
  canvasRef,
  scrollRef,
  scale,
  rotation,
  dpr,
  maxCanvasSide,
  baseW,
  baseH,
  colors,
  priority,
  enabled,
  queue,
}: DetailOptions) {
  const ticketRef = useRef<PdfRenderTicket | null>(null);
  const priorityRef = useRef(priority);
  useLayoutEffect(() => {
    priorityRef.current = priority;
    if (priority !== null) ticketRef.current?.setPriority(bitmapPriority(priority, true) + 1);
  }, [priority]);

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const element = pageRef.current;
    const canvas = canvasRef.current;
    if (!enabled || !scroll || !element || !canvas) return;

    let idle: number | undefined;
    let drawn: Bounds | null = null;
    const getRegion = (margin: number) => {
      const scrollRect = scroll.getBoundingClientRect();
      const page = element.getBoundingClientRect();
      const viewport = {
        x: scrollRect.left + scroll.clientLeft,
        y: scrollRect.top + scroll.clientTop,
        width: scroll.clientWidth,
        height: scroll.clientHeight,
      };
      const visible = detailRegion(page, viewport, 0);
      if (!visible || !margin) return visible;
      // Keep the viewport at full DPR and shrink the extra margin on displays
      // whose visible region already approaches the canvas side limit.
      const room = ((maxCanvasSide - 2) / dpr - Math.max(visible.width, visible.height)) / 2;
      return detailRegion(page, viewport, Math.min(margin, Math.max(0, room)));
    };

    const renderVisible = () => {
      const priority = priorityRef.current;
      if (priority === null) return;
      ticketRef.current = queue.enqueue(canvas, bitmapPriority(priority, true) + 1, async (signal) => {
        const page = await pdf.getPage(pageNumber);
        if (signal.aborted) return;
        const looseRegion = getRegion(MARGIN);
        if (!looseRegion) return;
        const region = alignToPixels(looseRegion, dpr);
        const viewport = page.getViewport({ scale, rotation: normalizePdfRotation(page.rotate + rotation) });
        // The estimated page dimensions can change when this page first loads.
        // Wait for the measured geometry so the detail and base pixels align.
        if (Math.abs(baseW * scale - viewport.width) > 1 || Math.abs(baseH * scale - viewport.height) > 1) return;
        try {
          await renderCanvas({ page, viewport, canvas, outputScale: dpr, region, colors, signal });
          if (signal.aborted) return;
          Object.assign(canvas.style, {
            left: `${region.x}px`,
            top: `${region.y}px`,
            width: `${region.width}px`,
            height: `${region.height}px`,
            opacity: "1",
          });
          drawn = region;
        } finally {
          if (!drawn) releaseCanvas(canvas);
        }
      });
    };
    const schedule = () => {
      window.clearTimeout(idle);
      ticketRef.current?.cancel();
      ticketRef.current = null;
      if (drawn) {
        const visible = getRegion(0);
        if (visible && contains(drawn, visible)) return;
        drawn = null;
        releaseCanvas(canvas);
      }
      idle = window.setTimeout(renderVisible, IDLE_MS);
    };

    const resize = new ResizeObserver(schedule);
    resize.observe(scroll);
    scroll.addEventListener("scroll", schedule, { passive: true });
    schedule();
    return () => {
      resize.disconnect();
      scroll.removeEventListener("scroll", schedule);
      window.clearTimeout(idle);
      ticketRef.current?.cancel();
      ticketRef.current = null;
      releaseCanvas(canvas);
    };
  }, [pdf, pageNumber, pageRef, canvasRef, scrollRef, scale, rotation, dpr, maxCanvasSide, baseW, baseH, colors, enabled, queue]);
}
