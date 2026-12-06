import { memo, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { isMobile } from "@/services/api";
import { pdfjs, type PDFDocumentProxy, type PDFPageProxy } from "@/services/pdf";
import { cn } from "@/utils";
import type { Highlight } from "@/types";
import { hlClass, hlVars } from "../../store";
import { PdfAnnotations } from "./PdfAnnotations";
import type { PdfBitmapCache } from "./bitmapCache";
import type { PdfFindMatch } from "./findMatches";
import { buildOcrTextLayer, placeOcrTextLayer } from "./ocrTextLayer";
import { bitmapDimension, cappedOutputScale, releaseCanvas, renderCanvas, type PdfPageColors } from "./pageRendering";
import type { PdfRenderQueue, PdfRenderTicket } from "./renderQueue";
import { normalizePdfRotation, rotatePdfRect, type PdfPoint } from "./rotation";
import { usePdfDetail } from "./usePdfDetail";
import { usePdfFindHighlights } from "./usePdfFindHighlights";
import type { PdfOcrLineLoader } from "./usePdfTextSources";

const OVERSCAN_PRIORITY = 20;
const FADE_MS = 120;

type Rect = { x: number; y: number; w: number; h: number; p?: number };

interface PdfPageProps {
  pdf: PDFDocumentProxy;
  page: number;
  scale: number;
  dpr: number;
  baseW: number;
  baseH: number;
  rotation: number;
  highlights: Highlight[];
  activeId: string | null;
  invert: boolean;
  findMatches?: readonly PdfFindMatch[];
  activeFindMatch?: PdfFindMatch;
  readOcrLines?: PdfOcrLineLoader;
  onSize: (page: number, w: number, h: number) => void;
  onAnnotationNavigate: (page: number, position?: PdfPoint) => void;
  onAnnotationHistory?: (direction: -1 | 1) => void;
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
  rotation: number;
}

export const PdfPage = memo(function PdfPage({
  pdf, page, scale, dpr, baseW, baseH, rotation, highlights, activeId, invert, findMatches, activeFindMatch, onSize,
  onAnnotationNavigate, onAnnotationHistory, readOcrLines,
  queue, cache, scrollRef, priority, pageColors, previewing = false,
}: PdfPageProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const firstCanvas = useRef<HTMLCanvasElement>(null);
  const secondCanvas = useRef<HTMLCanvasElement>(null);
  const detailCanvas = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const textLayer = useRef<{ page: PDFPageProxy; layer: pdfjs.TextLayer } | null>(null);
  const retryOcrText = useRef<(() => void) | null>(null);
  const current = useRef({ scale, baseW, baseH, rotation });
  const [readyText, setReadyText] = useState<{
    pdf: PDFDocumentProxy;
    page: number;
    readOcrLines?: PdfOcrLineLoader;
    divs: HTMLElement[];
  }>();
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
  const cacheKey = JSON.stringify([page, colors, rotation]);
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
    if (front.current && front.current.rotation !== rotation) {
      // The old bitmap has a different orientation and would stretch into the new page box.
      finishFade();
      releaseCanvas(front.current.canvas);
      front.current = null;
    }
    const show = (canvas: HTMLCanvasElement, key?: string) => {
      const old = front.current?.canvas;
      front.current = { canvas, cache, cacheKey, sharpKey: key, rotation };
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
      const viewport = proxy.getViewport({ scale: 1, rotation: normalizePdfRotation(proxy.rotate + rotation) });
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
  }, [pdf, page, queue, cache, cacheKey, sharpKey, rotation, colors, mobile, baseDensity, baseBudget, baseSide, needsDetail, overscan, requestable]);

  useLayoutEffect(() => {
    current.current = { scale, baseW, baseH, rotation };
  }, [scale, baseW, baseH, rotation]);

  useLayoutEffect(() => {
    const mounted = textLayer.current;
    mounted?.layer.update({ viewport: mounted.page.getViewport({ scale, rotation: normalizePdfRotation(mounted.page.rotate + rotation) }) });
    // update() resizes the layer for pdf.js text; an OCR layer has its own geometry.
    if (mounted && textRef.current?.dataset.ocr) placeOcrTextLayer(textRef.current, mounted.page.getViewport({ scale: 1 }), rotation);
  }, [scale, dpr, rotation]);

  useLayoutEffect(() => {
    const container = textRef.current;
    const element = pageRef.current;
    if (!container || !element) return;
    let cancelled = false;
    let loaded: PDFPageProxy | undefined;
    let layer: pdfjs.TextLayer | undefined;
    void (async () => {
      const proxy = await pdf.getPage(page);
      if (cancelled) return;
      loaded = proxy;
      const base = proxy.getViewport({ scale: 1 });
      const { scale, baseW, baseH, rotation } = current.current;
      const quarterTurn = rotation % 180 !== 0;
      const width = quarterTurn ? baseH : baseW;
      const height = quarterTurn ? baseW : baseH;
      if (Math.abs(base.width - width) > 0.5 || Math.abs(base.height - height) > 0.5) onSize(page, base.width, base.height);
      element.style.setProperty("--pdf-user-unit", String(base.userUnit));
      layer = new pdfjs.TextLayer({
        textContentSource: proxy.streamTextContent(),
        container,
        viewport: proxy.getViewport({ scale, rotation: normalizePdfRotation(proxy.rotate + rotation) }),
      });
      textLayer.current = { page: proxy, layer };
      await layer.render();
      if (cancelled) return;
      const nativeDivs = layer.textDivs;
      const finishLayer = (divs: HTMLElement[]) => {
        const end = document.createElement("div");
        end.className = "endOfContent";
        container.append(end);
        container.dataset.readAloudReady = "true";
        setReadyText({ pdf, page, readOcrLines, divs });
      };
      if (!readOcrLines || layer.textContentItemsStr.some((text) => text.trim())) {
        finishLayer(nativeDivs);
        return;
      }
      const renderOcr = () => {
        retryOcrText.current = null;
        void readOcrLines(page).then((lines) => {
          if (cancelled) return;
          finishLayer(lines.length ? buildOcrTextLayer(container, lines, base, current.current.rotation) : nativeDivs);
        }).catch((error) => {
          if (cancelled) return;
          retryOcrText.current = renderOcr;
          container.dataset.readAloudReady = "true";
          console.warn("PDF OCR text layer failed", page, error);
        });
      };
      renderOcr();
    })().catch((error) => {
      if (!cancelled) {
        container.dataset.readAloudReady = "true";
        console.warn("PDF text layer failed", page, error);
      }
    });
    return () => {
      cancelled = true;
      retryOcrText.current = null;
      layer?.cancel();
      textLayer.current = null;
      container.replaceChildren();
      delete container.dataset.readAloudReady;
      delete container.dataset.ocr;
      // The proxy outlives the virtual page, but the detail operation index can be large.
      if (loaded) loaded.recordedBBoxes = null;
    };
  }, [pdf, page, onSize, readOcrLines]);

  useLayoutEffect(() => {
    // Find can recover from a failed OCR read while this page stays mounted.
    if (activeFindMatch || findMatches?.length) retryOcrText.current?.();
  }, [activeFindMatch, findMatches]);

  const divs = readyText?.pdf === pdf && readyText.page === page && readyText.readOcrLines === readOcrLines
    ? readyText.divs : undefined;
  const findRects = usePdfFindHighlights({
    divs,
    matches: findMatches, active: activeFindMatch, pageRef, scrollRef, rotation, previewing,
  });

  usePdfDetail({
    pdf, pageNumber: page, pageRef, canvasRef: detailCanvas, scrollRef, scale, dpr, rotation, maxCanvasSide: baseSide, baseW, baseH, colors,
    priority, queue, enabled: !previewing && requestable && !overscan &&
      displayed?.cache === cache && displayed.key === cacheKey && needsDetail,
  });

  const rects = useMemo(() => {
    const out: { id: string; color: Highlight["color"]; r: Rect }[] = [];
    for (const h of highlights) {
      if (h.anchor.kind !== "pdf") continue;
      for (const r of h.anchor.rects as Rect[]) {
        if ((r.p ?? h.anchor.page) === page) out.push({ id: h.id, color: h.color, r: rotatePdfRect(r, rotation) });
      }
    }
    return out;
  }, [highlights, page, rotation]);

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
            className={cn(hlClass(color), activeId === id && "active")}
            style={{ ...hlVars(color), left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%`, pointerEvents: "none" }}
          />
        ))}
      </div>
      <div ref={textRef} className="textLayer" />
      {findRects && (
        <div className="pointer-events-none absolute inset-0 z-[3] overflow-hidden" aria-hidden="true">
          {findRects.map(({ x, y, width, height, current }, i) => (
            <div
              key={i}
              className={cn("absolute", current ? "bg-[#ff9f1ccc]" : "bg-[#ffe16b80]")}
              style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` }}
            />
          ))}
        </div>
      )}
      <PdfAnnotations pdf={pdf} page={page} scale={scale} rotation={rotation} onNavigate={onAnnotationNavigate} onHistory={onAnnotationHistory} />
    </div>
  );
});
