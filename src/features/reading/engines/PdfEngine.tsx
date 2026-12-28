import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { observeElementOffset, useVirtualizer } from "@tanstack/react-virtual";
import { openPdf, type PDFDocumentProxy } from "@/services/pdf";
import { isMobile } from "@/services/api";
import { useReader, quoteFrom, type TocItem } from "../store";
import { useTouchSelection } from "../useTouchSelection";
import { useSettings } from "@/stores/settings";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { cn } from "@/utils";
import type { Document } from "@/types";
import { EngineError, EngineLoading, useReadingPalette, useTypography } from "./common";
import { PdfBitmapCache } from "./pdf/bitmapCache";
import { createMarginDetector, croppedOffset, fullPageX } from "./pdf/margins";
import { PdfPage } from "./pdf/PdfPage";
import { bitmapKey, previewOutputScale, releaseCanvas, renderCanvas } from "./pdf/pageRendering";
import { OVERSCAN_PRIORITY, PdfRenderQueue } from "./pdf/renderQueue";
import { usePdfZoom } from "./pdf/usePdfZoom";
import { clampZoom, CSS_PIXELS_PER_POINT, trimScrollPadding, type Point, type ZoomMode } from "./pdf/zoomMath";
import { createPdfRows, fitRows, getPdfRowGeometry, getPdfRowSize, getPdfRowSizes, pageVisible, reflowOffset } from "./pdf/spreadLayout";
import { normalizePdfRotation, rotatePdfPoint, rotatePdfRect } from "./pdf/rotation";
import { PdfFindBar } from "./pdf/PdfFindBar";
import { usePdfFind, type PdfFindTarget } from "./pdf/usePdfFind";
import { usePdfTextSources } from "./pdf/usePdfTextSources";
import { pushPdfHistory, stepPdfHistory, type PdfHistory } from "./pdf/pdfHistory";
import { pdfSelectionOffsets } from "./pdf/selectionQuote";
import { usePdfPrint } from "./pdf/usePdfPrint";
import { usePdfReadAloud } from "./pdf/usePdfReadAloud";

type Rect = { x: number; y: number; w: number; h: number; p?: number };
type Position = { page: number; frac: number; pageFraction: number; point?: Point };
type HistoryPosition = Position & { rotation: number };
type SingleScroll = { page: number } & ({ frac: number; point?: Point } | { pageFraction: number; centerOffsetX: number });
const GAP = 16;
const PAD = 24;
const PADDING_SCROLL_IDLE = 150;
const NO_EDGE_PADDING = { left: 0, top: 0, right: 0, bottom: 0 };
const ANNOTATION_ACTIONS = ".annotationLayer :is(a, .popupTriggerArea, .popupAnnotation, .popup, [data-pdf-annotation-action])";
export type { ZoomMode } from "./pdf/zoomMath";

const renderQueues = new WeakMap<PDFDocumentProxy, PdfRenderQueue>();
const sessionRotations = new Map<string, number>();

function queueFor(pdf: PDFDocumentProxy | null) {
  if (!pdf) return new PdfRenderQueue();
  const existing = renderQueues.get(pdf);
  if (existing) return existing;
  const queue = new PdfRenderQueue();
  renderQueues.set(pdf, queue);
  return queue;
}

function parseLocator(loc: string): { page: number; frac: number } {
  const [p, f] = loc.split("@");
  return { page: Math.max(1, parseInt(p, 10) || 1), frac: Math.min(1, Math.max(0, parseFloat(f) || 0)) };
}

function selectionElement(node: Node) {
  return node instanceof Element ? node : node.parentElement;
}

function syncAnnotationHitTesting(selection: Selection | null, root: HTMLElement) {
  let selectingText = false;
  if (selection && !selection.isCollapsed && selection.rangeCount) {
    const range = selection.getRangeAt(0);
    selectingText = [range.startContainer, range.endContainer].some((node) => {
      const layer = selectionElement(node)?.closest(".textLayer");
      return !!layer && root.contains(layer);
    });
    if (!selectingText && range.intersectsNode(root)) {
      // Select All can enclose text layers with both endpoints outside them.
      const ancestor = selectionElement(range.commonAncestorContainer);
      const scope = ancestor && root.contains(ancestor) ? ancestor : root;
      selectingText = [...scope.querySelectorAll(".textLayer")].some((layer) => range.intersectsNode(layer) && !!layer.textContent);
    }
  }
  root.classList.toggle("pdf-text-selecting", selectingText);
}

function mergeRects(rects: Rect[]): Rect[] {
  const sorted = [...rects].sort((a, b) => (a.p ?? 0) - (b.p ?? 0) || a.y - b.y || a.x - b.x);
  const out: Rect[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && last.p === r.p && Math.abs(last.y - r.y) < Math.min(last.h, r.h) * 0.5 && r.x <= last.x + last.w + 0.012) {
      const x1 = Math.min(last.x, r.x),
        y1 = Math.min(last.y, r.y);
      const x2 = Math.max(last.x + last.w, r.x + r.w),
        y2 = Math.max(last.y + last.h, r.y + r.h);
      Object.assign(last, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    } else out.push({ ...r });
  }
  return out;
}

export const PdfEngine = memo(function PdfEngine({
  doc,
  initial,
  presenting = false,
  findTarget,
}: {
  doc: Document;
  initial: string | null;
  presenting?: boolean;
  findTarget?: PdfFindTarget;
}) {
  const set = useReader((s) => s.set);
  const highlights = useReader((s) => s.highlights);
  const active = useReader((s) => s.activeHighlight);
  const zoomSetting = useSettings((s) => s.values["reading.pdfZoom"]);
  const layoutSetting = useSettings((s) => s.values["reading.pdfLayout"]);
  const spread = useSettings((s) => s.values["reading.pdfSpread"]);
  const cover = useSettings((s) => s.values["reading.pdfCoverPage"]);
  const rtl = useSettings((s) => s.values["reading.pdfRightToLeft"]);
  const layout = presenting ? "single" : layoutSetting;
  const pad = presenting ? 0 : PAD;
  const invertSetting = useSettings((s) => s.values["reading.pdfDarkInvert"]);
  const pdfDarkMode = useSettings((s) => s.values["reading.pdfDarkMode"]);
  const { theme: readingTheme } = useTypography();
  const { bg, fg, dark } = useReadingPalette(readingTheme);

  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [base, setBase] = useState({ w: 612, h: 792 });
  const [sizes, setSizes] = useState(new Map<number, { w: number; h: number }>());
  const [zoom, setZoom] = useState<ZoomMode>(zoomSetting);
  // Track the device pixel ratio: when the WebView's own page zoom changes it,
  // pages must re-render or their canvases stay low-resolution bitmaps that the
  // compositor merely stretches (which reads as "pixelated when zoomed").
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  const contentRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const edgePadding = useRef(NO_EDGE_PADDING);
  const viewOffset = useRef<Point>({ x: 0, y: 0 });
  const [, refreshPriorities] = useState(0);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [singlePage, setSinglePage] = useState(1);
  const [rotation, setRotation] = useState(() => sessionRotations.get(doc.id) ?? 0);
  const restored = useRef(false);

  const rotate = useCallback(
    (direction: 1 | -1) => {
      const next = ((sessionRotations.get(doc.id) ?? 0) + direction * 90 + 360) % 360;
      sessionRotations.set(doc.id, next);
      window.getSelection()?.removeAllRanges();
      set({ selection: null, activeHighlight: null });
      setRotation(next);
    },
    [doc.id, set],
  );
  const print = usePdfPrint(pdf, doc.title, rotation);
  const margins = useMemo(() => (pdf ? createMarginDetector(doc, pdf) : null), [doc, pdf]);
  useLayoutEffect(() => margins?.cancel, [margins]);

  useEffect(() => {
    let mq: MediaQueryList | null = null;
    const onChange = () => {
      setDpr(window.devicePixelRatio || 1);
      arm(); // the query only fires once per value, so re-arm for the new one
    };
    const arm = () => {
      mq?.removeEventListener("change", onChange);
      mq = matchMedia(`(resolution: ${window.devicePixelRatio || 1}x)`);
      mq.addEventListener("change", onChange);
    };
    arm();
    return () => mq?.removeEventListener("change", onChange);
  }, []);

  const { queue, cache } = useMemo(() => {
    return { queue: queueFor(pdf), cache: new PdfBitmapCache() };
  }, [pdf]);
  useLayoutEffect(
    () => () => {
      queue.clear();
      cache.clear();
    },
    [queue, cache],
  );

  const smartColors = useMemo(() => {
    if (!invertSetting || !dark || pdfDarkMode !== "smart") return undefined;
    return { background: bg, foreground: fg };
  }, [invertSetting, dark, pdfDarkMode, bg, fg]);

  // Load document, first page size and outline.
  useEffect(() => {
    let alive = true;
    let loaded: PDFDocumentProxy | null = null;
    openPdf(doc)
      .then(async (p) => {
        loaded = p;
        if (!alive) return p.loadingTask.destroy();
        const first = await p.getPage(1);
        if (!alive) return;
        const vp = first.getViewport({ scale: 1 });
        setBase({ w: vp.width, h: vp.height });
        setPdf(p);
        set({ pdf: p });
        // Resolve outline → page numbers.
        const outline = await p.getOutline().catch(() => null);
        if (outline && alive) {
          let count = 0;
          const resolve = async (items: typeof outline): Promise<TocItem[]> =>
            Promise.all(
              items.slice(0, 300).map(async (it) => {
                let locator: string | null = null;
                try {
                  if (count++ < 1500 && it.dest) {
                    const dest = typeof it.dest === "string" ? await p.getDestination(it.dest) : it.dest;
                    const ref = dest?.[0];
                    if (typeof ref === "number") locator = String(ref + 1);
                    else if (ref) locator = String((await p.getPageIndex(ref as never)) + 1);
                  }
                } catch {
                  /* unresolvable entry */
                }
                return { label: it.title, locator, children: it.items?.length ? await resolve(it.items) : [] };
              }),
            );
          const toc = await resolve(outline);
          if (alive) set({ toc });
        }
        // Discover differing page sizes in the background for small/medium documents.
        if (p.numPages <= 400) {
          let batch = new Map<number, { w: number; h: number }>();
          for (let n = 2; n <= p.numPages && alive; n++) {
            const pg = await p.getPage(n).catch(() => null);
            if (!alive) return;
            const v = pg?.getViewport({ scale: 1 });
            if (v && (Math.abs(v.width - vp.width) > 0.5 || Math.abs(v.height - vp.height) > 0.5)) {
              batch.set(n, { w: v.width, h: v.height });
            }
            if (batch.size && (n % 20 === 0 || n === p.numPages)) {
              const measured = batch;
              setSizes((prior) => new Map([...prior, ...measured]));
              batch = new Map();
            }
          }
        }
      })
      .catch((e) => alive && setError(e?.message ?? String(e)));
    return () => {
      alive = false;
      loaded?.loadingTask.destroy();
      set({ pdf: null });
    };
  }, [doc, set]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const readBox = () => {
      // Keep the fit calculation stable when a zoom adds a horizontal scrollbar.
      const { clientWidth: w, offsetHeight: h } = el;
      setBox((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    readBox();
    const ro = new ResizeObserver(readBox);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pdf]);

  const sizeOf = useCallback((page: number) => sizes.get(page) ?? base, [base, sizes]);
  const savedTrim = useSettings((s) => s.values["reading.sideTrim"]?.[doc.id]);
  const sideTrim = presenting || rotation % 180 || !Number.isFinite(savedTrim) ? 0 : Math.min(20, Math.max(0, savedTrim)) / 100;
  // Search can land on text the side trim hides. The margins show until it moves back to the main text.
  const [showMargins, setShowMargins] = useState(false);
  const trim = showMargins ? 0 : sideTrim;
  const fullSizeOf = useCallback(
    (page: number) => {
      const { w, h } = sizeOf(page);
      return rotation % 180 ? { w: h, h: w } : { w, h };
    },
    [rotation, sizeOf],
  );
  const displaySizeOf = useCallback(
    (page: number) => {
      const { w, h } = fullSizeOf(page);
      return { w: w * (1 - 2 * trim), h };
    },
    [fullSizeOf, trim],
  );
  const numPages = pdf?.numPages ?? 0;
  const rowLayout = useMemo(() => createPdfRows(numPages, spread && !presenting, cover, rtl), [numPages, spread, presenting, cover, rtl]);
  const singleRow = rowLayout.rowOf(singlePage);
  const rowSizes = useMemo(() => [...getPdfRowSizes(rowLayout, sizes.keys(), displaySizeOf)], [displaySizeOf, rowLayout, sizes]);
  const singlePages = rowLayout.pagesAt(singleRow);
  const singleSize = getPdfRowSize(singlePages, displaySizeOf);
  const scaleForZoom = useCallback(
    (mode: ZoomMode) => {
      const fitMode = presenting || typeof mode === "number" ? "fit-page" : mode;
      if (!box.w) return CSS_PIXELS_PER_POINT;
      const fit = fitRows(layout === "single" ? [[singlePages.length, singleSize]] : rowSizes, box.w, box.h, pad, GAP, fitMode);
      if (!Number.isFinite(fit)) return CSS_PIXELS_PER_POINT;
      if (presenting) return Math.max(0.01, fit);
      if (typeof mode === "number") return clampZoom(mode, Math.max(0.01, fit) / CSS_PIXELS_PER_POINT) * CSS_PIXELS_PER_POINT;
      return Math.max(0.01, Math.min(fit, clampZoom(fit / CSS_PIXELS_PER_POINT) * CSS_PIXELS_PER_POINT));
    },
    [box, layout, pad, presenting, singleSize.w, singleSize.h, singlePages.length, rowSizes],
  );
  const scale = scaleForZoom(zoom);
  const { zoomBy, requestZoom, cancelZoom, hud, commitAnchor, finishCommit, focalPage, previewing, previewRange } = usePdfZoom({
    enabled: !!pdf && !presenting,
    scrollRef,
    contentRef,
    scale,
    zoom,
    scaleForZoom,
    onCommit: setZoom,
  });

  const rowHeight = useCallback(
    (row: number) => getPdfRowSize(rowLayout.pagesAt(row), displaySizeOf).h * scale,
    [rowLayout, displaySizeOf, scale],
  );
  const virtualizer = useVirtualizer({
    count: layout === "continuous" ? rowLayout.count : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: rowHeight,
    gap: GAP,
    overscan: 2,
    paddingStart: pad,
    paddingEnd: pad,
    observeElementOffset: (instance, callback) =>
      observeElementOffset(instance, (offset, scrolling) => callback(offset - edgePadding.current.top, scrolling)),
  });

  const widthOf = (width: number, count: number) => width * scale + Math.max(0, count - 1) * GAP;
  const neededWidth =
    (layout === "single"
      ? widthOf(singleSize.w, singlePages.length)
      : Math.max(0, ...rowSizes.map(([count, size]) => widthOf(size.w, count)))) +
    pad * 2;
  // clientWidth is rounded: on a scaled display the real width can be a fraction less
  // (a 10px scrollbar is 10.4px at 125%). Content that fits leaves 1px slack, or a
  // horizontal scrollbar appears that scrolls by one device pixel.
  const contentWidth = neededWidth - box.w < 1 ? box.w - 1 : neededWidth;
  const geometryOf = useCallback(
    (index: number) => getPdfRowGeometry(rowLayout.pagesAt(index), displaySizeOf, scale, GAP, contentWidth),
    [rowLayout, displaySizeOf, scale, contentWidth],
  );
  const singleTop = Math.max(pad, (box.h - singleSize.h * scale) / 2);
  const contentHeight = () => Math.max(box.h, layout === "single" ? singleSize.h * scale + pad * 2 : virtualizer.getTotalSize());
  const height = contentHeight();

  const lastLoc = useRef<Position>({ page: 1, frac: 0, pageFraction: 0 });
  const preferredPage = useRef<number | null>(null);
  const pendingSingleScroll = useRef<SingleScroll | null>(null);
  const previousLayout = useRef({ scale, sizes, layout, box, contentWidth, rowLayout, rotation, presenting, geometryOf, trim, singleTop });
  const history = useRef<PdfHistory<HistoryPosition>>({ back: [], forward: [] });
  const [historyVersion, setHistoryVersion] = useState(0);

  const setEdgePadding = useCallback((padding: typeof NO_EDGE_PADDING) => {
    const stage = stageRef.current;
    if (!stage) return;
    edgePadding.current = padding;
    const { top, right, bottom, left } = padding;
    stage.style.padding = padding === NO_EDGE_PADDING ? "" : `${top}px ${right}px ${bottom}px ${left}px`;
  }, []);

  const clearEdgePadding = useCallback(() => {
    const el = scrollRef.current;
    const { left, top, right, bottom } = edgePadding.current;
    if (!el || !(left || top || right || bottom)) return;
    const x = el.scrollLeft - left;
    const y = el.scrollTop - top;
    setEdgePadding(NO_EDGE_PADDING);
    el.scrollLeft = x;
    el.scrollTop = y;
  }, [setEdgePadding]);

  const trimEdgePadding = useCallback(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    const padding = edgePadding.current;
    const { left, top, right, bottom } = padding;
    if (!el || !content || content.style.transform || !(left || top || right || bottom)) return;

    const scrollTop = el.scrollTop;
    const viewportHeight = el.clientHeight;
    const x = trimScrollPadding({
      scrollOffset: el.scrollLeft,
      viewportSize: el.clientWidth,
      contentSize: content.offsetWidth,
      start: left,
      end: right,
    });
    if (x.start !== left || x.end !== right) {
      setEdgePadding({ ...padding, left: x.start, right: x.end });
      el.scrollLeft = x.scrollOffset;
    }

    // Removing horizontal padding can hide the scrollbar and change viewport height.
    const contentHeight = content.offsetHeight;
    const grownViewport = el.clientHeight > viewportHeight;
    const visibleBottom = Math.ceil(scrollTop + el.clientHeight - top - contentHeight);
    const y = trimScrollPadding({
      scrollOffset: scrollTop,
      viewportSize: el.clientHeight,
      contentSize: contentHeight,
      start: top,
      end: grownViewport ? Math.max(bottom, visibleBottom) : bottom,
    });
    if (y.start !== top || y.end !== bottom) {
      setEdgePadding({ ...edgePadding.current, top: y.start, bottom: y.end });
    }
    if (el.scrollTop !== y.scrollOffset) el.scrollTop = y.scrollOffset;
  }, [setEdgePadding]);

  const syncViewOffset = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const x = el.scrollLeft - edgePadding.current.left;
    const y = el.scrollTop - edgePadding.current.top;
    // Update the virtualizer before the browser dispatches a scroll event for a layout write.
    virtualizer.scrollOffset = y;
    const prior = viewOffset.current;
    if (prior.x === x && prior.y === y) return;
    const next = { x, y };
    viewOffset.current = next;
    // The virtualizer already updates on row changes. Only crossings of actual
    // page edges (including shorter spread partners and horizontal pans) need more.
    const changed = (row: number, top: number) =>
      geometryOf(row).pages.some((frame) => pageVisible(frame, top, prior, box) !== pageVisible(frame, top, next, box));
    if (
      layout === "single" ? changed(singleRow, singleTop) : virtualizer.getVirtualItems().some((item) => changed(item.index, item.start))
    ) {
      refreshPriorities((v) => v + 1);
    }
  }, [virtualizer, layout, singleRow, singleTop, geometryOf, box]);

  const publishPosition = useCallback(
    (position: Position) => {
      if (!pdf) return;
      lastLoc.current = position;
      const { page, frac } = position;
      const total = pdf.numPages;
      const locator = `${page}@${frac.toFixed(3)}`;
      const progress = Math.min(1, (page - 1 + (layout === "single" ? 1 : frac)) / total);
      const current = useReader.getState().location;
      if (current?.locator === locator && current.total === total && current.progress === progress) return;
      set({
        location: {
          locator,
          progress,
          label: `Page ${page} of ${total}`,
          page,
          total,
          readKey: String(page),
        },
      });
    },
    [pdf, layout, set],
  );

  const scrollToPage = useCallback(
    (page: number, frac = 0, point?: Point) => {
      const el = scrollRef.current;
      if (!pdf || !el) return;
      cancelZoom();
      clearEdgePadding();
      const p = Math.min(Math.max(1, page), pdf.numPages);
      preferredPage.current = p;
      const row = rowLayout.rowOf(p);
      if (layout === "single") {
        if (p !== singlePage) {
          pendingSingleScroll.current = { page: p, frac, point };
          setSinglePage(p);
          return;
        }
      }
      if (layout === "continuous" && contentRef.current) {
        // Initial restore and layout switches can measure new rows before React writes their height.
        contentRef.current.style.height = `${Math.max(box.h, virtualizer.getTotalSize())}px`;
      }
      const top = layout === "single" ? singleTop : (virtualizer.measurementsCache[row]?.start ?? 0);
      const geometry = geometryOf(row);
      const target = geometry.pages.find((item) => item.page === p);
      if (target && !presenting) {
        if (point) el.scrollLeft = target.x + croppedOffset(point.x, trim, target.w);
        else if (geometry.pages.length > 1 && (target.x < el.scrollLeft || target.x >= el.scrollLeft + el.clientWidth)) {
          el.scrollLeft = target.x - pad;
        }
      }
      el.scrollTop =
        point && target && !presenting
          ? top + point.y * target.h
          : layout === "single"
            ? frac * Math.max(0, geometry.h + pad * 2 - el.clientHeight)
            : top + frac * (target?.h ?? geometry.h);
      if (target) {
        const actualPoint = { x: fullPageX((el.scrollLeft - target.x) / target.w, trim), y: (el.scrollTop - top) / target.h };
        const pageFraction = Math.min(1, Math.max(0, actualPoint.y));
        const scrollRange = Math.max(1, geometry.h + pad * 2 - el.clientHeight);
        publishPosition({
          page: p,
          frac: layout === "single" ? el.scrollTop / scrollRange : pageFraction,
          pageFraction,
          point: actualPoint,
        });
      }
      syncViewOffset();
    },
    [
      pdf,
      layout,
      singlePage,
      singleTop,
      rowLayout,
      geometryOf,
      pad,
      trim,
      presenting,
      box.h,
      virtualizer,
      cancelZoom,
      clearEdgePadding,
      publishPosition,
      syncViewOffset,
    ],
  );

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;

    const previous = previousLayout.current;
    const layoutChanged = previous.layout !== layout || previous.rowLayout !== rowLayout || previous.presenting !== presenting;
    const rotationChanged = previous.rotation !== rotation;
    const boxChanged = previous.box !== box;
    if (layoutChanged || boxChanged || rotationChanged) {
      cancelZoom();
      clearEdgePadding();
    } else if (previewing && !commitAnchor.current) return;

    const viewportChanged = previous.scale !== scale || layoutChanged || boxChanged || rotationChanged;
    const sizesChanged = previous.sizes !== sizes;
    const trimChanged = previous.trim !== trim;
    previousLayout.current = { scale, sizes, layout, box, contentWidth, rowLayout, rotation, presenting, geometryOf, trim, singleTop };
    const anchorIndex = rowLayout.rowOf(lastLoc.current.page);
    const oldPageStart = layout === "single" ? previous.singleTop : virtualizer.measurementsCache[anchorIndex]?.start;

    if (layoutChanged) {
      pendingSingleScroll.current = null;
      if (layout === "single" && restored.current) {
        const { page, pageFraction } = lastLoc.current;
        pendingSingleScroll.current =
          previous.presenting !== presenting
            ? { page, frac: 0 }
            : { page, pageFraction, centerOffsetX: viewOffset.current.x - previous.contentWidth / 2 };
        if (page !== singlePage) {
          setSinglePage(page);
          return;
        }
      }
    }

    if (layout === "continuous" && (viewportChanged || sizesChanged || commitAnchor.current)) virtualizer.measure();
    if (commitAnchor.current?.zoom === zoom) {
      const measuredHeight = contentHeight();
      content.style.height = `${measuredHeight}px`;
      finishCommit(
        (page) => {
          if (page === null) return { x: 0, y: 0 };
          const index = rowLayout.rowOf(page);
          const y = layout === "single" ? singleTop : virtualizer.measurementsCache[index]?.start;
          const target = geometryOf(index).pages.find((item) => item.page === page);
          if (target && y !== undefined) return { x: target.x - (trim * target.w) / (1 - 2 * trim), y };
        },
        ({ x, y }) => {
          if (typeof zoom !== "number") {
            clearEdgePadding();
            el.scrollLeft = x;
            el.scrollTop = y;
            return;
          }
          // Allow the anchor to stay put even when the page is narrower or shorter
          // than the viewport, or the scroll position would pass a document edge.
          const left = Math.max(0, Math.ceil(-x));
          const top = Math.max(0, Math.ceil(-y));
          const right = Math.max(0, Math.ceil(x + el.clientWidth - contentWidth));
          setEdgePadding({ ...NO_EDGE_PADDING, left, right });
          const bottom = Math.max(0, Math.ceil(y + el.clientHeight - measuredHeight));
          setEdgePadding({ left, top, right, bottom });
          el.scrollLeft = x + left;
          el.scrollTop = y + top;
        },
      );
      trimEdgePadding();
      syncViewOffset();
    } else if (layout === "single" && pendingSingleScroll.current?.page === singlePage) {
      const position = pendingSingleScroll.current;
      pendingSingleScroll.current = null;
      if ("pageFraction" in position) {
        el.scrollLeft = contentWidth / 2 + position.centerOffsetX;
        el.scrollTop = singleTop + position.pageFraction * displaySizeOf(singlePage).h * scale;
        syncViewOffset();
      } else {
        scrollToPage(position.page, position.frac, position.point);
      }
    } else if ((viewportChanged || sizesChanged || trimChanged) && restored.current) {
      content.style.height = `${contentHeight()}px`;
      if (layoutChanged || rotationChanged) {
        const { page, frac, pageFraction } = lastLoc.current;
        scrollToPage(page, layoutChanged ? pageFraction : frac);
      } else if (!presenting) {
        const page = lastLoc.current.page;
        const before = previous.geometryOf(anchorIndex).pages.find((item) => item.page === page);
        const after = geometryOf(anchorIndex).pages.find((item) => item.page === page);
        const top = layout === "single" ? singleTop : virtualizer.measurementsCache[anchorIndex]?.start;
        if (before && after && oldPageStart !== undefined && top !== undefined) {
          const next = reflowOffset(
            { frame: before, top: oldPageStart, trim: previous.trim, width: previous.box.w },
            { frame: after, top, trim, width: box.w },
            viewOffset.current,
          );
          el.scrollLeft = next.x + edgePadding.current.left;
          el.scrollTop = next.y + edgePadding.current.top;
        }
      }
      trimEdgePadding();
      syncViewOffset();
    } else if (boxChanged || layoutChanged) {
      syncViewOffset();
    }
  });

  const readPosition = useCallback((): Position | null => {
    const el = scrollRef.current;
    if (!el || !pdf || (layout === "single" && pendingSingleScroll.current)) return null;
    const scrollLeft = el.scrollLeft - edgePadding.current.left;
    const scrollTop = el.scrollTop - edgePadding.current.top;
    let page = singlePage;
    let row = singleRow;
    let top = singleTop;
    if (layout === "continuous") {
      const probe = scrollTop + el.clientHeight * 0.3;
      const item = virtualizer.getVirtualItemForOffset(probe);
      if (!item) return null;
      const picked = preferredPage.current;
      const pickedItem = picked === null ? undefined : virtualizer.measurementsCache[rowLayout.rowOf(picked)];
      const pickedFrame = pickedItem && geometryOf(pickedItem.index).pages.find((frame) => frame.page === picked);
      if (
        picked !== null &&
        pickedItem &&
        pickedFrame &&
        pickedItem.start < scrollTop + el.clientHeight &&
        pickedItem.start + pickedFrame.h > scrollTop &&
        pickedFrame.x < scrollLeft + el.clientWidth &&
        pickedFrame.x + pickedFrame.w > scrollLeft
      ) {
        page = picked;
        row = pickedItem.index;
        top = pickedItem.start;
      } else {
        preferredPage.current = null;
        row = item.index;
        top = item.start;
        const viewCenter = scrollLeft + el.clientWidth / 2;
        const centerPage = geometryOf(row).pages.find((entry) => entry.x <= viewCenter && entry.x + entry.w >= viewCenter);
        page = centerPage?.page ?? Math.min(...rowLayout.pagesAt(row));
      }
    }
    const geometry = geometryOf(row);
    const target = geometry.pages.find((entry) => entry.page === page);
    if (!target) return null;
    const point = { x: fullPageX((scrollLeft - target.x) / target.w, trim), y: (scrollTop - top) / target.h };
    const pageFraction = Math.min(1, Math.max(0, point.y));
    const range = geometry.h + pad * 2 - el.clientHeight;
    const frac = layout === "single" ? Math.min(1, Math.max(0, scrollTop / Math.max(1, range))) : pageFraction;
    return { page, frac, pageFraction, point };
  }, [pdf, layout, singlePage, singleRow, singleTop, rowLayout, virtualizer, geometryOf, pad, trim]);

  // Report location on scroll.
  const report = useCallback(() => {
    const position = readPosition();
    if (position) publishPosition(position);
  }, [readPosition, publishPosition]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    let trimTimer = 0;
    let publishedAt = -Infinity;
    const on = () => {
      if (!raf) {
        raf = requestAnimationFrame((now) => {
          raf = 0;
          const position = readPosition();
          if (position) {
            // Keep anchors exact, but avoid updating every reader control on each pixel.
            if (position.page !== lastLoc.current.page || now - publishedAt >= 80) {
              publishPosition(position);
              publishedAt = now;
            } else lastLoc.current = position;
          }
          syncViewOffset();
        });
      }
      // Rebasing a leading edge writes scroll offsets, so wait for smooth or inertial scrolling to settle.
      window.clearTimeout(trimTimer);
      trimTimer = window.setTimeout(() => {
        trimEdgePadding();
        syncViewOffset();
        report();
      }, PADDING_SCROLL_IDLE);
    };
    el.addEventListener("scroll", on, { passive: true });
    return () => {
      el.removeEventListener("scroll", on);
      cancelAnimationFrame(raf);
      window.clearTimeout(trimTimer);
    };
  }, [readPosition, publishPosition, report, syncViewOffset, trimEdgePadding]);
  useEffect(report, [report, singlePage]);

  // Restore initial position once the layout is known.
  useLayoutEffect(() => {
    if (!pdf || !box.w || restored.current) return;
    restored.current = true;
    const { page, frac } = parseLocator(initial ?? "1");
    lastLoc.current = { page, frac, pageFraction: frac };
    scrollToPage(page, frac);
  }, [pdf, box.w, initial, scrollToPage]);

  const navigate = useCallback(
    (page: number, frac = 0, point?: Point, recordSamePage = false) => {
      if (!pdf) return;
      const current = readPosition() ?? lastLoc.current;
      const nextPage = Math.min(pdf.numPages, Math.max(1, page));
      if (recordSamePage || current.page !== nextPage || Math.abs(current.frac - frac) > 0.001 || point) {
        history.current = pushPdfHistory(history.current, { ...current, rotation });
        setHistoryVersion((version) => version + 1);
      }
      scrollToPage(nextPage, frac, point);
    },
    [pdf, readPosition, scrollToPage, rotation],
  );

  const annotationNavigate = useCallback((page: number, point?: Point) => navigate(page, 0, point), [navigate]);
  const currentPage = useCallback(() => (readPosition() ?? lastLoc.current).page, [readPosition]);
  const findNavigate = useCallback(
    (page: number, record: boolean) => {
      if (record) navigate(page, 0, undefined, true);
      else if (currentPage() !== page) scrollToPage(page);
    },
    [navigate, currentPage, scrollToPage],
  );
  const { readOcrLines, readIndexedText } = usePdfTextSources(pdf, doc);
  const find = usePdfFind(pdf, currentPage, findNavigate, {
    readOcrLines,
    readIndexedText,
    enabled: !presenting && box.w > 0,
    target: findTarget,
  });
  const closeFind = find.close;
  const stopFollowing = find.stopFollowing;
  useEffect(() => {
    if (!find.activeMatch) setShowMargins(false);
  }, [find.activeMatch]);
  const readAloud = usePdfReadAloud({
    pdf,
    scrollRef,
    language: doc.language,
    currentPage,
    readOcrLines,
    openPage: (page) => {
      stopFollowing();
      scrollToPage(page);
    },
  });
  const stepHistory = useCallback(
    (direction: -1 | 1) => {
      const result = stepPdfHistory(history.current, direction, { ...(readPosition() ?? lastLoc.current), rotation });
      if (!result) return;
      stopFollowing();
      history.current = result.history;
      setHistoryVersion((version) => version + 1);
      const { page, frac, point, rotation: previousRotation } = result.position;
      scrollToPage(page, frac, point && rotatePdfPoint(point, rotation - previousRotation));
    },
    [readPosition, scrollToPage, stopFollowing, rotation],
  );
  useBackHandler(find.isOpen && !presenting, closeFind, BackPriority.search);
  useEffect(() => {
    if (presenting) closeFind();
  }, [presenting, closeFind]);

  const turn = useCallback(
    (direction: -1 | 1) => {
      if (layout === "single") {
        const pages = rowLayout.pagesAt(singleRow + direction);
        if (pages.length) scrollToPage(Math.min(...pages));
      } else {
        const el = scrollRef.current;
        const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
        if (el) el.scrollBy({ top: direction * el.clientHeight * 0.9, behavior });
      }
    },
    [layout, rowLayout, singleRow, scrollToPage],
  );

  // Register imperative API.
  useEffect(() => {
    if (!pdf) return;
    set({
      engine: {
        readAloud: presenting ? undefined : readAloud,
        goTo: (loc) => {
          const { page, frac } = parseLocator(loc);
          navigate(page, frac);
        },
        goToHighlight: (h) => {
          if (h.anchor.kind !== "pdf") return;
          const first = h.anchor.rects[0];
          const rect = first && rotatePdfRect(first, rotation);
          navigate(h.anchor.page, 0, rect ? { x: Math.max(0, rect.x - 0.05), y: Math.max(0, rect.y - 0.05) } : undefined);
          set({ activeHighlight: null });
        },
        next: () => turn(1),
        prev: () => turn(-1),
        zoom: zoomBy,
        // The scrubber issues repeated previews during a drag. Only explicit jumps enter history.
        goToPage: (p) => scrollToPage(p),
        find: find.open,
        history: {
          back: history.current.back.length ? () => stepHistory(-1) : undefined,
          forward: history.current.forward.length ? () => stepHistory(1) : undefined,
        },
        rotate,
        detectMargin: margins?.detect,
        print: isMobile() ? undefined : print,
        bookmarkTarget: () => {
          const l = lastLoc.current;
          return { locator: String(l.page), label: `Page ${l.page}`, sortKey: l.page };
        },
        clearSelection: () => window.getSelection()?.removeAllRanges(),
      },
    });
  }, [
    pdf,
    set,
    scrollToPage,
    navigate,
    turn,
    zoomBy,
    find.open,
    historyVersion,
    stepHistory,
    rotate,
    rotation,
    margins,
    print,
    readAloud,
    presenting,
  ]);

  // Expose zoom state to the toolbar.
  const percent = Math.round((scale / CSS_PIXELS_PER_POINT) * 100);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("bookshelf:pdf-zoom", { detail: { zoom, percent: hud ?? percent } }));
  }, [zoom, hud, percent]);
  useEffect(() => {
    const on = (e: Event) => requestZoom((e as CustomEvent<ZoomMode>).detail);
    window.addEventListener("bookshelf:set-pdf-zoom", on);
    return () => window.removeEventListener("bookshelf:set-pdf-zoom", on);
  }, [requestZoom]);

  // A text selection inside the pages → pending highlight.
  const captureSelection = useCallback(
    (sel: Selection, root: HTMLElement) => {
      const range = sel.getRangeAt(0);
      if ([range.startContainer, range.endContainer].some((node) => selectionElement(node)?.closest(".annotationLayer"))) return;
      const text = sel.toString().replace(/\s+\n/g, "\n").trim();
      if (!text) return;
      const pages = [...root.querySelectorAll<HTMLElement>("[data-page]")].filter((el) => range.intersectsNode(el));
      if (!pages.length) return;
      const rects: Rect[] = [];
      const clientRects = [...range.getClientRects()];
      for (const el of pages) {
        const page = Number(el.dataset.page);
        const b = el.getBoundingClientRect();
        for (const r of clientRects) {
          if (r.width < 1 || r.height < 1 || (rotation % 180 ? r.width > b.width * 0.15 : r.height > b.height * 0.15)) continue;
          const x1 = Math.max(r.left, b.left),
            y1 = Math.max(r.top, b.top);
          const x2 = Math.min(r.right, b.right),
            y2 = Math.min(r.bottom, b.bottom);
          if (x2 <= x1 || y2 <= y1) continue;
          rects.push({
            ...rotatePdfRect(
              { x: (x1 - b.left) / b.width, y: (y1 - b.top) / b.height, w: (x2 - x1) / b.width, h: (y2 - y1) / b.height },
              -rotation,
            ),
            p: page,
          });
        }
      }
      if (!rects.length) return;
      const firstPage = Math.min(...rects.map((rect) => rect.p ?? 1));
      const layer = root.querySelector(`[data-page="${firstPage}"] .textLayer`);
      const { pageText, start, end } = pdfSelectionOffsets(range, layer);
      const merged = mergeRects(rects);
      const bounds = range.getBoundingClientRect();
      set({
        activeHighlight: null,
        selection: {
          text,
          range: range.cloneRange(),
          anchor: { kind: "pdf", page: firstPage, rects: merged, quote: quoteFrom(pageText, start, end), start },
          locator: String(firstPage),
          label: `Page ${firstPage}`,
          sortKey: firstPage + (merged[0]?.y ?? 0),
          rect: { x: bounds.left, y: bounds.top, w: bounds.width, h: bounds.height },
        },
      });
    },
    [rotation, set],
  );

  useTouchSelection(!presenting, () => scrollRef.current, captureSelection, syncAnnotationHitTesting);

  // Selection → pending highlight; click on highlight → open its popover.
  const onMouseUp = useCallback(
    (e: React.MouseEvent) => {
      if (presenting) return;
      setTimeout(() => {
        const sel = window.getSelection();
        const root = scrollRef.current;
        if (!sel || !root) return;
        if (sel.isCollapsed || !sel.rangeCount) {
          if ((e.target as Element).closest(ANNOTATION_ACTIONS)) return;
          const pageEl = (e.target as HTMLElement).closest<HTMLElement>("[data-page]");
          if (!pageEl) return set({ selection: null });
          const page = Number(pageEl.dataset.page);
          const b = pageEl.getBoundingClientRect();
          const { x, y } = rotatePdfPoint({ x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height }, -rotation);
          const hit = useReader
            .getState()
            .highlights.find(
              (h) =>
                h.anchor.kind === "pdf" &&
                (h.anchor.rects as Rect[]).some(
                  (r) => (r.p ?? (h.anchor as { page: number }).page) === page && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h,
                ),
            );
          if (hit) {
            set({ activeHighlight: { id: hit.id, rect: { x: e.clientX - 1, y: e.clientY - 8, w: 2, h: 16 } }, selection: null });
          } else set({ selection: null, activeHighlight: null });
          return;
        }
        captureSelection(sel, root);
      }, 0);
    },
    [presenting, rotation, set, captureSelection],
  );

  const onSize = useCallback(
    (page: number, w: number, h: number) => {
      if (Math.abs(w - base.w) <= 0.5 && Math.abs(h - base.h) <= 0.5) return;
      setSizes((prior) => (prior.has(page) ? prior : new Map(prior).set(page, { w, h })));
    },
    [base],
  );

  // Single-page mode has no virtual overscan. Warm adjacent turns without
  // mounting hidden pages that could interfere with selection and search.
  useEffect(() => {
    if (!pdf || layout !== "single" || previewing || typeof createImageBitmap !== "function") return;
    const adjacent = [...rowLayout.pagesAt(singleRow + 1), ...rowLayout.pagesAt(singleRow - 1)];
    const jobs = adjacent.map((page) => {
      const key = bitmapKey(page, smartColors, rotation);
      if (cache.get(key)) return;
      return queue.enqueue({}, OVERSCAN_PRIORITY, async (signal) => {
        const proxy = await pdf.getPage(page);
        if (signal.aborted || cache.get(key)) return;
        const base = proxy.getViewport({ scale: 1 });
        onSize(page, base.width, base.height);
        const viewport = proxy.getViewport({ scale: 1, rotation: normalizePdfRotation(proxy.rotate + rotation) });
        const canvas = document.createElement("canvas");
        try {
          const outputScale = previewOutputScale(viewport.width, viewport.height, isMobile());
          await renderCanvas({ page: proxy, viewport, canvas, outputScale, colors: smartColors, signal });
          if (signal.aborted) return;
          const bitmap = await createImageBitmap(canvas);
          if (signal.aborted) bitmap.close();
          else cache.set(key, bitmap);
        } finally {
          releaseCanvas(canvas);
        }
      });
    });
    return () => jobs.forEach((job) => job?.cancel());
  }, [pdf, layout, previewing, rowLayout, singleRow, smartColors, rotation, cache, queue, onSize]);

  if (error) return <EngineError message={error} />;
  if (!pdf) return <EngineLoading />;

  const invert = invertSetting && dark && !smartColors;
  const renderPage = (page: number, priority: number) => {
    const { w, h } = fullSizeOf(page);
    return (
      <PdfPage
        pdf={pdf}
        page={page}
        rotation={rotation}
        scale={scale}
        dpr={dpr}
        baseW={w}
        baseH={h}
        highlights={highlights}
        activeId={active?.id ?? null}
        invert={invert}
        findMatches={find.matchesByPage.get(page)}
        activeFindMatch={find.activeMatch?.page === page ? find.activeMatch : undefined}
        readOcrLines={readOcrLines}
        onAnnotationNavigate={annotationNavigate}
        onAnnotationHistory={stepHistory}
        onSize={onSize}
        queue={queue}
        cache={cache}
        scrollRef={scrollRef}
        priority={priority}
        pageColors={smartColors}
        previewing={previewing}
        sideTrim={sideTrim}
        trimmed={trim > 0}
        onFindMargin={setShowMargins}
      />
    );
  };

  const items = virtualizer.getVirtualItems();
  const rows = new Map(items.map((item) => [item.index, item]));
  if (previewRange && layout === "continuous") {
    // A zoom-out can reveal pages beyond the normal scroll overscan.
    const first = virtualizer.getVirtualItemForOffset(previewRange.top)?.index;
    const last = virtualizer.getVirtualItemForOffset(previewRange.bottom)?.index;
    if (first !== undefined && last !== undefined) {
      for (const item of virtualizer.measurementsCache.slice(first, last + 1)) rows.set(item.index, item);
    }
  }
  const center = focalPage.current ?? lastLoc.current.page;
  const renderRow = (index: number, top: number) =>
    geometryOf(index).pages.map(({ page, x, w, h }) => {
      const visible = pageVisible({ x, w, h }, top, viewOffset.current, box);
      const distance = Math.abs(page - center) / numPages;
      const priority = !visible ? OVERSCAN_PRIORITY + distance : page === center ? 0 : 10 + distance;
      return (
        <div key={page} className="absolute" style={{ top, left: x, width: w, height: h, overflow: trim ? "clip" : "visible" }}>
          <div style={{ width: fullSizeOf(page).w * scale, marginLeft: -trim * fullSizeOf(page).w * scale }}>
            {renderPage(page, priority)}
          </div>
        </div>
      );
    });
  return (
    <div className="relative flex h-full flex-col">
      {/* The zoom HUD is anchored to the scroll viewport, so it stays below the Find row. */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {/* dir="ltr": page geometry and the zoom maths use physical scrollLeft, whatever the app's direction. */}
        <div
          ref={scrollRef}
          dir="ltr"
          data-pdf-dark-pages={invertSetting && dark ? "" : undefined}
          className={cn(
            "pdf-scroll min-h-0 flex-1",
            presenting
              ? "select-none overflow-hidden bg-black [&_.textLayer]:pointer-events-none"
              : "reader-scroll overflow-auto bg-bg-subtle",
          )}
          // --pdf-view-*: native PDF comment popups size themselves against this viewport.
          style={
            {
              ...(box.w > 0 && { "--pdf-view-w": `${box.w}px`, "--pdf-view-h": `${box.h}px` }),
              ...(presenting ? { touchAction: "pan-y", scrollbarGutter: "auto" } : { background: bg, color: fg }),
              // A fitted page owns horizontal swipes. Leave native horizontal panning enabled when zoomed in.
              ...(layout === "single" && contentWidth <= box.w ? { touchAction: "pan-y" } : {}),
              ...(invert && { "--pdf-invert-page-bg": bg }),
              ...(readingTheme === "true-black" && { "--pdf-invert": 1, "--pdf-invert-brightness": 0.85 }),
            } as CSSProperties
          }
          onMouseUp={onMouseUp}
          onClick={
            presenting
              ? (e) => {
                  if (!(e.target as Element).closest(ANNOTATION_ACTIONS) && window.getSelection()?.isCollapsed !== false) turn(1);
                }
              : undefined
          }
        >
          <div ref={stageRef} className="pdf-scroll-stage">
            <div ref={contentRef} className="relative" style={{ width: contentWidth, height }}>
              {layout === "continuous"
                ? [...rows.values()].sort((a, b) => a.index - b.index).flatMap((item) => renderRow(item.index, item.start))
                : renderRow(singleRow, singleTop)}
            </div>
          </div>
        </div>
        <div
          aria-hidden="true"
          className={cn(
            "pdf-zoom-hud pointer-events-none absolute left-1/2 top-4 z-10 -translate-x-1/2 rounded-full bg-surface px-3 py-1.5 text-[12px] font-medium tabular-nums shadow-md",
            hud === null || presenting ? "opacity-0" : "opacity-100",
          )}
        >
          {hud ?? percent}%
        </div>
      </div>
      {!presenting && <PdfFindBar find={find} />}
    </div>
  );
});

/** Lazily rendered page thumbnails for the side panel. */
export function PdfThumbnails({ onPick, current }: { onPick: (page: number) => void; current: number }) {
  const pdf = useReader((s) => s.pdf);
  const ref = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count: pdf?.numPages ?? 0, getScrollElement: () => ref.current, estimateSize: () => 196, overscan: 4 });
  useEffect(() => {
    if (current > 0) v.scrollToIndex(current - 1, { align: "auto" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);
  if (!pdf) return null;
  return (
    <div ref={ref} className="h-full overflow-y-auto px-3 py-2">
      <div style={{ height: v.getTotalSize(), position: "relative" }}>
        {v.getVirtualItems().map((it) => (
          <button
            key={it.key}
            onClick={() => onPick(it.index + 1)}
            className="absolute inset-x-0 flex flex-col items-center gap-1 py-2"
            style={{ top: it.start, height: it.size }}
          >
            <Thumb pdf={pdf} page={it.index + 1} active={current === it.index + 1} />
            <span className={cn("text-[11px] tabular-nums", current === it.index + 1 ? "font-semibold text-accent" : "text-subtle")}>
              {it.index + 1}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

const Thumb = memo(function Thumb({ pdf, page, active }: { pdf: PDFDocumentProxy; page: number; active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const job = queueFor(pdf).enqueue(canvas, 30, async (signal) => {
      const p = await pdf.getPage(page);
      if (signal.aborted) return;
      const vp1 = p.getViewport({ scale: 1 });
      const vp = p.getViewport({ scale: 220 / vp1.width });
      canvas.width = vp.width;
      canvas.height = vp.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const task = p.render({ canvas, canvasContext: ctx, viewport: vp });
      const cancel = () => task.cancel();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await task.promise;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    });
    return () => {
      job.cancel();
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [pdf, page]);
  return (
    <canvas
      ref={ref}
      className={cn(
        "h-[150px] w-auto max-w-[110px] rounded-[3px] bg-white object-contain shadow-sm ring-1 ring-border",
        active && "ring-2 ring-accent",
      )}
    />
  );
});
