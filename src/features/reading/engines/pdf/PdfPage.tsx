import { memo, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api, isMobile } from "@/services/api";
import { useOcr } from "@/services/ocr";
import { pdfjs, type PDFDocumentProxy, type PDFPageProxy } from "@/services/pdf";
import { useLibrary } from "@/stores/library";
import { cn } from "@/utils";
import type { Highlight, OcrLine } from "@/types";
import { useReader } from "../../store";
import type { PdfBitmapCache } from "./bitmapCache";
import { buildOcrTextLayer } from "./ocrTextLayer";
import { bitmapDimension, cappedOutputScale, releaseCanvas, renderCanvas, type PdfPageColors } from "./pageRendering";
import type { PdfRenderQueue, PdfRenderTicket } from "./renderQueue";
import { usePdfDetail } from "./usePdfDetail";

const OVERSCAN_PRIORITY = 20;
const FADE_MS = 120;
const OCR_CACHE_PAGES = 64;
const ocrPages = new WeakMap<PDFDocumentProxy, Map<number, Promise<OcrLine[]>>>();

type Rect = { x: number; y: number; w: number; h: number; p?: number };

interface PdfPageProps {
  pdf: PDFDocumentProxy;
  page: number;
  scale: number;
  dpr: number;
  baseW: number;
  baseH: number;
  highlights: Highlight[];
  activeId: string | null;
  invert: boolean;
  find: string;
  onSize: (page: number, w: number, h: number) => void;
  queue: PdfRenderQueue;
  cache: PdfBitmapCache;
  scrollRef: RefObject<HTMLDivElement | null>;
  priority: number | null;
  pageColors?: PdfPageColors;
  previewing?: boolean;
}

interface DisplayedBitmap {
  canvas: HTMLCanvasElement;
  cache: PdfBitmapCache;
  cacheKey: string;
  sharpKey?: string;
}

function markSearchMatches(container: HTMLElement, query: string) {
  container.querySelectorAll(".pdf-find").forEach((span) => span.classList.remove("pdf-find"));
  const words = query.trim().toLowerCase().split(/\s+/).filter((word) => word.length > 1);
  if (!words.length) return;
  container.querySelectorAll("span").forEach((span) => {
    const text = span.textContent?.toLowerCase() ?? "";
    if (words.some((word) => text.includes(word))) span.classList.add("pdf-find");
  });
}

function loadOcrLines(pdf: PDFDocumentProxy, id: string, page: number) {
  const pages = ocrPages.get(pdf) ?? new Map<number, Promise<OcrLine[]>>();
  ocrPages.set(pdf, pages);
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
}

export const PdfPage = memo(function PdfPage({
  pdf, page, scale, dpr, baseW, baseH, highlights, activeId, invert, find, onSize,
  queue, cache, scrollRef, priority, pageColors, previewing = false,
}: PdfPageProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const firstCanvas = useRef<HTMLCanvasElement>(null);
  const secondCanvas = useRef<HTMLCanvasElement>(null);
  const detailCanvas = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const textLayer = useRef<{ page: PDFPageProxy; layer: pdfjs.TextLayer } | null>(null);
  const readerDoc = useReader((s) => s.doc);
  const ocrId = useLibrary((s) => {
    const doc = readerDoc && (s.byId[readerDoc.id] ?? readerDoc);
    return doc?.textSource === "ocr" ? doc.id : null;
  });
  const ocrRunning = useOcr((s) => ocrId !== null && !!s.jobs[ocrId]);
  const current = useRef({ scale, baseW, baseH, find });
  const front = useRef<DisplayedBitmap | null>(null);
  const fade = useRef<{ oldCanvas: HTMLCanvasElement; animation: Animation } | null>(null);
  const ticket = useRef<PdfRenderTicket | null>(null);
  const priorityRef = useRef(priority);
  const [displayed, setDisplayed] = useState<{ cache: PdfBitmapCache; key: string }>();
  const mobile = isMobile();
  const baseBudget = mobile ? 4_000_000 : 8_000_000;
  const baseSide = mobile ? 4096 : 8192;
  const overscan = priority !== null && priority >= OVERSCAN_PRIORITY;
  const requestable = priority !== null;
  const background = pageColors?.background;
  const foreground = pageColors?.foreground;
  const colors = useMemo(() => background && foreground ? { background, foreground } : undefined, [background, foreground]);
  const cacheKey = JSON.stringify([page, colors]);
  const w = baseW * scale;
  const h = baseH * scale;
  const requestedDensity = scale * dpr;
  const baseDensity = cappedOutputScale(baseW, baseH, requestedDensity, baseBudget, baseSide);
  const needsDetail = baseDensity < requestedDensity;
  const sharpKey = `${cacheKey}:${bitmapDimension(baseW, baseDensity)}:${bitmapDimension(baseH, baseDensity)}`;

  useLayoutEffect(() => {
    priorityRef.current = priority;
    if (priority !== null) ticket.current?.setPriority(priority);
  }, [priority]);

  useLayoutEffect(() => {
    const first = firstCanvas.current;
    const second = secondCanvas.current;
    return () => {
      fade.current?.animation.cancel();
      fade.current = null;
      front.current = null;
      if (first) releaseCanvas(first);
      if (second) releaseCanvas(second);
    };
  }, []);

  useLayoutEffect(() => {
    const first = firstCanvas.current;
    const second = secondCanvas.current;
    if (!first || !second) return;

    const finishFade = () => {
      if (!fade.current) return;
      const { animation, oldCanvas } = fade.current;
      fade.current = null;
      animation.cancel();
      releaseCanvas(oldCanvas);
    };
    const backCanvas = () => {
      finishFade();
      return front.current?.canvas === first ? second : first;
    };
    const show = (canvas: HTMLCanvasElement, key?: string) => {
      const old = front.current?.canvas;
      front.current = { canvas, cache, cacheKey, sharpKey: key };
      setDisplayed((current) => current?.cache === cache && current.key === cacheKey ? current : { cache, key: cacheKey });
      canvas.style.zIndex = "1";
      canvas.style.opacity = "1";
      if (!old) return;
      old.style.zIndex = "0";
      if (!key || typeof canvas.animate !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        releaseCanvas(old);
        return;
      }
      const animation = canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: "ease-out" });
      // Layout changes and newer renders can interrupt a canvas swap.
      void animation.finished.catch((error) => {
        if (error?.name !== "AbortError") console.warn("PDF canvas fade failed", error);
      });
      fade.current = { animation, oldCanvas: old };
      animation.onfinish = () => {
        if (fade.current?.animation === animation) finishFade();
      };
    };

    const showsPage = () => front.current?.cache === cache && front.current.cacheKey === cacheKey;
    if (!showsPage()) {
      const bitmap = cache.get(cacheKey);
      if (bitmap) {
        const canvas = backCanvas();
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext("2d", { alpha: false });
        if (context) {
          context.drawImage(bitmap, 0, 0);
          show(canvas);
        } else releaseCanvas(canvas);
      }
    }
    if (!requestable || (showsPage() && (overscan || front.current?.sharpKey === sharpKey))) return;

    ticket.current = queue.enqueue(first, priorityRef.current ?? OVERSCAN_PRIORITY, async (signal) => {
      const proxy = await pdf.getPage(page);
      if (signal.aborted) return;
      const viewport = proxy.getViewport({ scale: 1 });
      const outputScale = cappedOutputScale(viewport.width, viewport.height, baseDensity, baseBudget, baseSide);
      const previewScale = cappedOutputScale(viewport.width, viewport.height, 1, mobile ? 550_000 : 1_500_000, 2048);
      const draw = async (output: number, sharp: boolean) => {
        const canvas = backCanvas();
        try {
          await renderCanvas({
            page: proxy, viewport, canvas, outputScale: output, colors, signal,
            recordOperations: sharp && needsDetail && !proxy.recordedBBoxes,
          });
          if (signal.aborted) return;
          show(canvas, sharp ? `${cacheKey}:${canvas.width}:${canvas.height}` : undefined);
          const previous = cache.get(cacheKey);
          const resizeWidth = Math.min(canvas.width, bitmapDimension(viewport.width, previewScale));
          const resizeHeight = Math.min(canvas.height, bitmapDimension(viewport.height, previewScale));
          if ((!previous || resizeWidth * resizeHeight > previous.width * previous.height * 1.4) &&
            typeof createImageBitmap === "function") {
            try {
              const bitmap = await createImageBitmap(canvas, { resizeWidth, resizeHeight, resizeQuality: "low" });
              if (signal.aborted) bitmap.close();
              else cache.set(cacheKey, bitmap);
            } catch (error) {
              if (!signal.aborted) console.warn("PDF preview capture failed", error);
            }
          }
        } finally {
          if (front.current?.canvas !== canvas) releaseCanvas(canvas);
        }
      };

      // Keep the look-ahead work small. The sharp pass runs when a page becomes visible.
      if (overscan || (!showsPage() && outputScale > previewScale * 1.4)) {
        await draw(previewScale, false);
      }
      if (!overscan && !signal.aborted) await draw(outputScale, true);
    });
    return () => {
      ticket.current?.cancel();
      ticket.current = null;
    };
  }, [pdf, page, queue, cache, cacheKey, sharpKey, colors, mobile, baseDensity, baseBudget, baseSide, needsDetail, overscan, requestable]);

  useLayoutEffect(() => {
    current.current = { scale, baseW, baseH, find };
  }, [scale, baseW, baseH, find]);

  useLayoutEffect(() => {
    const mounted = textLayer.current;
    mounted?.layer.update({ viewport: mounted.page.getViewport({ scale }) });
  }, [scale, dpr]);

  useLayoutEffect(() => {
    if (textRef.current) markSearchMatches(textRef.current, find);
  }, [find]);

  useLayoutEffect(() => {
    const container = textRef.current;
    const element = pageRef.current;
    if (!container || !element) return;
    // A rerun can replace indexed lines while the same PDF proxy stays open.
    if (!ocrId || ocrRunning) ocrPages.delete(pdf);
    let cancelled = false;
    let loaded: PDFPageProxy | undefined;
    let layer: pdfjs.TextLayer | undefined;
    void (async () => {
      const proxy = await pdf.getPage(page);
      if (cancelled) return;
      loaded = proxy;
      const base = proxy.getViewport({ scale: 1 });
      const { scale, baseW, baseH } = current.current;
      if (Math.abs(base.width - baseW) > 0.5 || Math.abs(base.height - baseH) > 0.5) onSize(page, base.width, base.height);
      element.style.setProperty("--pdf-user-unit", String(base.userUnit));
      layer = new pdfjs.TextLayer({
        textContentSource: proxy.streamTextContent(),
        container,
        viewport: proxy.getViewport({ scale }),
      });
      textLayer.current = { page: proxy, layer };
      await layer.render();
      if (cancelled) return;
      if (ocrId && !ocrRunning && !layer.textContentItemsStr.some((text) => text.trim())) {
        const lines = await loadOcrLines(pdf, ocrId, page);
        if (cancelled) return;
        if (lines.length) buildOcrTextLayer(container, lines, base);
      }
      const end = document.createElement("div");
      end.className = "endOfContent";
      container.append(end);
      markSearchMatches(container, current.current.find);
    })().catch((error) => {
      if (!cancelled) console.warn("PDF text layer failed", page, error);
    });
    return () => {
      cancelled = true;
      layer?.cancel();
      textLayer.current = null;
      container.replaceChildren();
      // The proxy outlives the virtual page, but the detail operation index can be large.
      if (loaded) loaded.recordedBBoxes = null;
    };
  }, [pdf, page, onSize, ocrId, ocrRunning]);

  usePdfDetail({
    pdf, pageNumber: page, pageRef, canvasRef: detailCanvas, scrollRef, scale, dpr, maxCanvasSide: baseSide, baseW, baseH, colors,
    priority, queue, enabled: !previewing && requestable && !overscan &&
      displayed?.cache === cache && displayed.key === cacheKey && needsDetail,
  });

  const rects = useMemo(() => {
    const out: { id: string; color: string; r: Rect }[] = [];
    for (const h of highlights) {
      if (h.anchor.kind !== "pdf") continue;
      for (const r of h.anchor.rects as Rect[]) {
        if ((r.p ?? h.anchor.page) === page) out.push({ id: h.id, color: h.color, r });
      }
    }
    return out;
  }, [highlights, page]);

  return (
    <div
      ref={pageRef}
      data-page={page}
      data-pdf-page={page}
      role="group"
      aria-label={`Page ${page}`}
      className={cn("pdf-page mx-auto", invert && "pdf-dim")}
      style={{ width: w, height: h, backgroundColor: colors?.background, ["--total-scale-factor" as string]: `calc(${scale} * var(--pdf-user-unit, 1))` }}
    >
      <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[2px]" aria-hidden="true">
        <canvas ref={firstCanvas} className="pdf-base-canvas" width={0} height={0} style={{ opacity: 0 }} />
        <canvas ref={secondCanvas} className="pdf-base-canvas" width={0} height={0} style={{ opacity: 0 }} />
        <canvas ref={detailCanvas} className="pdf-detail-canvas" width={0} height={0} style={{ opacity: 0, zIndex: 2 }} />
      </div>
      <div className="pdf-hl-layer">
        {rects.map(({ id, color, r }, i) => (
          <div
            key={`${id}-${i}`}
            data-hl={id}
            className={cn(`hl-${color}`, activeId === id && "active")}
            style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%`, pointerEvents: "none" }}
          />
        ))}
      </div>
      <div ref={textRef} className="textLayer" />
    </div>
  );
});
