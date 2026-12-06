import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { observeElementOffset, useVirtualizer } from "@tanstack/react-virtual";
import { openPdf, type PDFDocumentProxy } from "@/services/pdf";
import { useReader, quoteFrom, type TocItem } from "../store";
import { useSettings } from "@/stores/settings";
import { cn } from "@/utils";
import type { Document } from "@/types";
import { EngineError, EngineLoading, readingPalette } from "./common";
import { PdfBitmapCache } from "./pdf/bitmapCache";
import { PdfPage } from "./pdf/PdfPage";
import { PdfRenderQueue } from "./pdf/renderQueue";
import { usePdfZoom } from "./pdf/usePdfZoom";
import { clampZoom, CSS_PIXELS_PER_POINT, trimScrollPadding, type Point, type ZoomMode } from "./pdf/zoomMath";

type Rect = { x: number; y: number; w: number; h: number; p?: number };
type SingleScroll = { page: number } & ({ frac: number } | { pageFraction: number; centerOffsetX: number });
const GAP = 16;
const PAD = 24;
const PADDING_SCROLL_IDLE = 150;
const NO_EDGE_PADDING = { left: 0, top: 0, right: 0, bottom: 0 };
export type { ZoomMode } from "./pdf/zoomMath";

const renderQueues = new WeakMap<PDFDocumentProxy, PdfRenderQueue>();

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

function mergeRects(rects: Rect[]): Rect[] {
  const sorted = [...rects].sort((a, b) => (a.p ?? 0) - (b.p ?? 0) || a.y - b.y || a.x - b.x);
  const out: Rect[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && last.p === r.p && Math.abs(last.y - r.y) < Math.min(last.h, r.h) * 0.5 && r.x <= last.x + last.w + 0.012) {
      const x1 = Math.min(last.x, r.x), y1 = Math.min(last.y, r.y);
      const x2 = Math.max(last.x + last.w, r.x + r.w), y2 = Math.max(last.y + last.h, r.y + r.h);
      Object.assign(last, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    } else out.push({ ...r });
  }
  return out;
}

export function PdfEngine({ doc, initial }: { doc: Document; initial: string | null }) {
  const set = useReader((s) => s.set);
  const highlights = useReader((s) => s.highlights);
  const active = useReader((s) => s.activeHighlight);
  const find = useReader((s) => s.findQuery);
  const zoomSetting = useSettings((s) => s.values["reading.pdfZoom"]);
  const layout = useSettings((s) => s.values["reading.pdfLayout"]);
  const invertSetting = useSettings((s) => s.values["reading.pdfDarkInvert"]);
  const pdfDarkMode = useSettings((s) => s.values["reading.pdfDarkMode"]);
  const readingTheme = useSettings((s) => s.values["reading.theme"]);
  const [dark, setDark] = useState(document.documentElement.classList.contains("dark"));
  const [palette, setPalette] = useState(() => readingPalette("auto"));

  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [base, setBase] = useState({ w: 612, h: 792 });
  const sizes = useRef(new Map<number, { w: number; h: number }>());
  const [sizeVersion, setSizeVersion] = useState(0);
  const [zoom, setZoom] = useState<ZoomMode>(zoomSetting);
  // Track the device pixel ratio: when the WebView's own page zoom changes it,
  // pages must re-render or their canvases stay low-resolution bitmaps that the
  // compositor merely stretches (which reads as "pixelated when zoomed").
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  const contentRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const edgePadding = useRef(NO_EDGE_PADDING);
  const [viewOffset, setViewOffset] = useState<Point>({ x: 0, y: 0 });
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [singlePage, setSinglePage] = useState(1);
  const restored = useRef(false);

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

  useEffect(() => {
    const mo = new MutationObserver(() => {
      setDark(document.documentElement.classList.contains("dark"));
      setPalette(readingPalette("auto"));
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-palette", "data-accent"] });
    return () => mo.disconnect();
  }, []);

  const { queue, cache } = useMemo(() => {
    return { queue: queueFor(pdf), cache: new PdfBitmapCache() };
  }, [pdf]);
  useLayoutEffect(() => () => {
    queue.clear();
    cache.clear();
  }, [queue, cache]);

  const smartColors = useMemo(() => {
    if (!invertSetting || !dark || pdfDarkMode !== "smart") return undefined;
    const colors = readingTheme === "auto" ? palette : readingPalette(readingTheme);
    return { background: colors.bg, foreground: colors.fg };
  }, [invertSetting, dark, pdfDarkMode, readingTheme, palette]);

  // Load document, first page size and outline.
  useEffect(() => {
    let alive = true;
    let loaded: PDFDocumentProxy | null = null;
    openPdf(doc)
      .then(async (p) => {
        loaded = p;
        if (!alive) return p.loadingTask.destroy();
        const first = await p.getPage(1);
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
                    if (dest && dest[0]) locator = String((await p.getPageIndex(dest[0] as never)) + 1);
                  }
                } catch {
                  /* unresolvable entry */
                }
                return { label: it.title, locator, children: it.items?.length ? await resolve(it.items) : [] };
              }),
            );
          set({ toc: await resolve(outline) });
        }
        // Discover differing page sizes in the background for small/medium documents.
        if (p.numPages <= 400) {
          for (let n = 2; n <= p.numPages && alive; n++) {
            const pg = await p.getPage(n);
            const v = pg.getViewport({ scale: 1 });
            if (Math.abs(v.width - vp.width) > 0.5 || Math.abs(v.height - vp.height) > 0.5) {
              sizes.current.set(n, { w: v.width, h: v.height });
              if (n % 20 === 0) setSizeVersion((x) => x + 1);
            }
          }
          if (alive) setSizeVersion((x) => x + 1);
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
      setBox((prev) => prev.w === w && prev.h === h ? prev : { w, h });
    };
    readBox();
    const ro = new ResizeObserver(readBox);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pdf]);

  const sizeOf = useCallback((page: number) => sizes.current.get(page) ?? base, [base]);
  const scaleForZoom = useCallback((mode: ZoomMode) => {
    if (typeof mode === "number") return clampZoom(mode) * CSS_PIXELS_PER_POINT;
    if (!box.w) return CSS_PIXELS_PER_POINT;
    const s = sizeOf(layout === "single" ? singlePage : 1);
    const fw = (box.w - PAD * 2) / s.w;
    const fit = mode === "fit-width" ? fw : Math.min(fw, (box.h - PAD * 2) / s.h);
    return clampZoom(fit / CSS_PIXELS_PER_POINT) * CSS_PIXELS_PER_POINT;
  }, [box, layout, singlePage, sizeOf, sizeVersion]);
  const scale = scaleForZoom(zoom);
  const { zoomBy, requestZoom, cancelZoom, hud, commitAnchor, finishCommit, focalPage, previewing, previewRange } = usePdfZoom({
    enabled: !!pdf,
    scrollRef,
    contentRef,
    scale,
    zoom,
    scaleForZoom,
    onCommit: setZoom,
  });

  const numPages = pdf?.numPages ?? 0;
  const virtualizer = useVirtualizer({
    count: layout === "continuous" ? numPages : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => sizeOf(i + 1).h * scale + GAP,
    overscan: 2,
    paddingStart: PAD,
    paddingEnd: PAD,
    observeElementOffset: (instance, callback) => observeElementOffset(
      instance,
      (offset, scrolling) => callback(offset - edgePadding.current.top, scrolling),
    ),
  });

  const widestPage = useMemo(() => {
    let width = base.w;
    for (const size of sizes.current.values()) width = Math.max(width, size.w);
    return width;
  }, [base, sizeVersion]);
  const contentWidth = Math.max(box.w, (layout === "single" ? sizeOf(singlePage).w : widestPage) * scale + PAD * 2);
  const contentHeight = () => Math.max(
    box.h,
    layout === "single" ? sizeOf(singlePage).h * scale + PAD * 2 : virtualizer.getTotalSize(),
  );
  const height = contentHeight();

  const lastLoc = useRef({ page: 1, frac: 0, pageFraction: 0 });
  const pendingSingleScroll = useRef<SingleScroll | null>(null);
  const previousLayout = useRef({ scale, sizeVersion, layout, box, contentWidth });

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
      scrollOffset: el.scrollLeft, viewportSize: el.clientWidth, contentSize: content.offsetWidth,
      start: left, end: right,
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
      scrollOffset: scrollTop, viewportSize: el.clientHeight, contentSize: contentHeight,
      start: top, end: grownViewport ? Math.max(bottom, visibleBottom) : bottom,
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
    setViewOffset((prior) => prior.x === x && prior.y === y ? prior : { x, y });
  }, [virtualizer]);

  const scrollToPage = useCallback(
    (page: number, frac = 0, smooth = false) => {
      const el = scrollRef.current;
      if (!pdf || !el) return;
      cancelZoom();
      clearEdgePadding();
      const p = Math.min(Math.max(1, page), pdf.numPages);
      if (layout === "single") {
        if (p !== singlePage) {
          pendingSingleScroll.current = { page: p, frac };
          setSinglePage(p);
        } else {
          el.scrollTop = frac * Math.max(0, sizeOf(p).h * scale + PAD * 2 - el.clientHeight);
          syncViewOffset();
        }
        return;
      }
      virtualizer.getTotalSize();
      const offset = virtualizer.measurementsCache[p - 1]?.start ?? 0;
      const h = sizeOf(p).h * scale;
      el.scrollTo({ top: offset + frac * h, behavior: smooth ? "smooth" : "auto" });
      if (!smooth) syncViewOffset();
    },
    [pdf, layout, singlePage, virtualizer, sizeOf, scale, cancelZoom, clearEdgePadding, syncViewOffset],
  );

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;

    const previous = previousLayout.current;
    const layoutChanged = previous.layout !== layout;
    const boxChanged = previous.box !== box;
    if (layoutChanged || boxChanged) {
      cancelZoom();
      clearEdgePadding();
    } else if (previewing && !commitAnchor.current) return;

    const viewportChanged = previous.scale !== scale || layoutChanged || boxChanged;
    const sizesChanged = previous.sizeVersion !== sizeVersion;
    previousLayout.current = { scale, sizeVersion, layout, box, contentWidth };
    const anchorIndex = lastLoc.current.page - 1;
    const oldPageStart = virtualizer.measurementsCache[anchorIndex]?.start;

    if (layoutChanged) {
      pendingSingleScroll.current = null;
      if (layout === "single" && restored.current) {
        const { page, pageFraction } = lastLoc.current;
        pendingSingleScroll.current = { page, pageFraction, centerOffsetX: viewOffset.x - previous.contentWidth / 2 };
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
      finishCommit((page) => {
        if (page === null) return { x: 0, y: 0 };
        const y = layout === "single" ? PAD : virtualizer.measurementsCache[page - 1]?.start;
        if (y === undefined) return;
        return { x: (contentWidth - sizeOf(page).w * scale) / 2, y };
      }, ({ x, y }) => {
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
      });
      trimEdgePadding();
      syncViewOffset();
    } else if (layout === "single" && pendingSingleScroll.current?.page === singlePage) {
      const position = pendingSingleScroll.current;
      pendingSingleScroll.current = null;
      if ("pageFraction" in position) {
        el.scrollLeft = contentWidth / 2 + position.centerOffsetX;
        el.scrollTop = PAD + position.pageFraction * sizeOf(singlePage).h * scale;
      } else {
        el.scrollTop = position.frac * Math.max(0, sizeOf(singlePage).h * scale + PAD * 2 - el.clientHeight);
      }
      syncViewOffset();
    } else if ((viewportChanged || sizesChanged) && layout === "continuous" && restored.current) {
      content.style.height = `${contentHeight()}px`;
      if (viewportChanged) {
        const { page, frac, pageFraction } = lastLoc.current;
        scrollToPage(page, layoutChanged ? pageFraction : frac);
        if (layoutChanged) el.scrollLeft = viewOffset.x + (contentWidth - previous.contentWidth) / 2;
      } else {
        // Dimensions discovered in the background can move earlier rows.
        // Preserve the exact scroll position relative to the current page.
        const newPageStart = virtualizer.measurementsCache[anchorIndex]?.start;
        if (oldPageStart !== undefined && newPageStart !== undefined) el.scrollTop += newPageStart - oldPageStart;
        el.scrollLeft += (contentWidth - previous.contentWidth) / 2;
      }
      trimEdgePadding();
      syncViewOffset();
    } else if (boxChanged || layoutChanged) {
      syncViewOffset();
    }
  });

  // Report location on scroll.
  const report = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !pdf) return;
    if (layout === "single" && pendingSingleScroll.current) return;
    let page = singlePage, frac = 0, pageFraction = 0;
    const scrollTop = el.scrollTop - edgePadding.current.top;
    if (layout === "continuous") {
      const probe = scrollTop + el.clientHeight * 0.3;
      const item = virtualizer.getVirtualItemForOffset(probe);
      if (!item) return;
      page = item.index + 1;
      frac = Math.min(1, Math.max(0, (scrollTop - item.start) / Math.max(1, item.size - GAP)));
      pageFraction = frac;
    } else {
      const pageHeight = sizeOf(singlePage).h * scale;
      const range = pageHeight + PAD * 2 - el.clientHeight;
      frac = range > 0 ? Math.min(1, Math.max(0, scrollTop / range)) : 0;
      pageFraction = Math.min(1, Math.max(0, (scrollTop - PAD) / pageHeight));
    }
    lastLoc.current = { page, frac, pageFraction };
    const n = pdf.numPages;
    set({
      location: {
        locator: `${page}@${frac.toFixed(3)}`,
        progress: n ? Math.min(1, (page - 1 + (layout === "single" ? 1 : frac)) / n) : 0,
        label: `Page ${page} of ${n}`,
        page,
        total: n,
        readKey: String(page),
      },
    });
  }, [pdf, layout, singlePage, virtualizer, sizeOf, scale, set]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    let trimTimer = 0;
    const on = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        syncViewOffset();
        report();
      });
      // Rebasing a leading edge writes scroll offsets, so wait for smooth or inertial scrolling to settle.
      window.clearTimeout(trimTimer);
      trimTimer = window.setTimeout(() => {
        trimEdgePadding();
        syncViewOffset();
      }, PADDING_SCROLL_IDLE);
    };
    el.addEventListener("scroll", on, { passive: true });
    return () => {
      el.removeEventListener("scroll", on);
      cancelAnimationFrame(raf);
      window.clearTimeout(trimTimer);
    };
  }, [report, syncViewOffset, trimEdgePadding]);
  useEffect(report, [report, singlePage]);

  // Restore initial position once the layout is known.
  useLayoutEffect(() => {
    if (!pdf || !box.w || restored.current) return;
    restored.current = true;
    const { page, frac } = parseLocator(initial ?? "1");
    lastLoc.current = { page, frac, pageFraction: frac };
    scrollToPage(page, frac);
  }, [pdf, box.w, initial, scrollToPage]);

  // Register imperative API.
  useEffect(() => {
    if (!pdf) return;
    set({
      engine: {
        goTo: (loc) => {
          const { page, frac } = parseLocator(loc);
          scrollToPage(page, frac, false);
        },
        goToHighlight: (h) => {
          if (h.anchor.kind !== "pdf") return;
          const first = h.anchor.rects[0];
          scrollToPage(h.anchor.page, first ? Math.max(0, first.y - 0.05) : 0, false);
          set({ activeHighlight: null });
        },
        next: () => {
          if (layout === "single") scrollToPage(singlePage + 1);
          else scrollRef.current?.scrollBy({ top: scrollRef.current.clientHeight * 0.9, behavior: "smooth" });
        },
        prev: () => {
          if (layout === "single") scrollToPage(singlePage - 1);
          else scrollRef.current?.scrollBy({ top: -scrollRef.current.clientHeight * 0.9, behavior: "smooth" });
        },
        zoom: zoomBy,
        goToPage: (p) => scrollToPage(p),
        bookmarkTarget: () => {
          const l = lastLoc.current;
          return { locator: String(l.page), label: `Page ${l.page}`, sortKey: l.page };
        },
        clearSelection: () => window.getSelection()?.removeAllRanges(),
      },
    });
  }, [pdf, set, scrollToPage, layout, singlePage, zoomBy]);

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

  // Selection → pending highlight; click on highlight → open its popover.
  const onMouseUp = useCallback(
    (e: React.MouseEvent) => {
      setTimeout(() => {
        const sel = window.getSelection();
        const root = scrollRef.current;
        if (!sel || !root) return;
        if (sel.isCollapsed || !sel.rangeCount) {
          const pageEl = (e.target as HTMLElement).closest<HTMLElement>("[data-page]");
          if (!pageEl) return set({ selection: null });
          const page = Number(pageEl.dataset.page);
          const b = pageEl.getBoundingClientRect();
          const x = (e.clientX - b.left) / b.width, y = (e.clientY - b.top) / b.height;
          const hit = useReader.getState().highlights.find(
            (h) => h.anchor.kind === "pdf" && (h.anchor.rects as Rect[]).some((r) => (r.p ?? (h.anchor as { page: number }).page) === page && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h),
          );
          if (hit) {
            set({ activeHighlight: { id: hit.id, rect: { x: e.clientX - 1, y: e.clientY - 8, w: 2, h: 16 } }, selection: null });
          } else set({ selection: null, activeHighlight: null });
          return;
        }
        const range = sel.getRangeAt(0);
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
            if (r.width < 1 || r.height < 1 || r.height > b.height * 0.15) continue;
            const x1 = Math.max(r.left, b.left), y1 = Math.max(r.top, b.top);
            const x2 = Math.min(r.right, b.right), y2 = Math.min(r.bottom, b.bottom);
            if (x2 <= x1 || y2 <= y1) continue;
            rects.push({ x: (x1 - b.left) / b.width, y: (y1 - b.top) / b.height, w: (x2 - x1) / b.width, h: (y2 - y1) / b.height, p: page });
          }
        }
        if (!rects.length) return;
        const firstPage = Number(pages[0].dataset.page);
        const layer = pages[0].querySelector(".textLayer");
        let start = 0, pageText = "";
        if (layer) {
          const pre = document.createRange();
          pre.setStart(layer, 0);
          try {
            pre.setEnd(range.startContainer, range.startOffset);
            start = pre.toString().length;
          } catch {
            start = 0;
          }
          pageText = layer.textContent ?? "";
        }
        const merged = mergeRects(rects);
        const bounds = range.getBoundingClientRect();
        set({
          activeHighlight: null,
          selection: {
            text,
            anchor: { kind: "pdf", page: firstPage, rects: merged, quote: quoteFrom(pageText, start, start + text.length), start },
            locator: String(firstPage),
            label: `Page ${firstPage}`,
            sortKey: firstPage + (merged[0]?.y ?? 0),
            rect: { x: bounds.left, y: bounds.top, w: bounds.width, h: bounds.height },
          },
        });
      }, 0);
    },
    [set],
  );

  const onSize = useCallback((page: number, w: number, h: number) => {
    const prior = sizes.current.get(page);
    if (prior?.w === w && prior.h === h) return;
    sizes.current.set(page, { w, h });
    setSizeVersion((v) => v + 1);
  }, []);

  if (error) return <EngineError message={error} />;
  if (!pdf) return <EngineLoading />;

  const invert = invertSetting && dark && !smartColors;
  const renderPage = (page: number, priority: number) => {
    const { w, h } = sizeOf(page);
    return (
      <PdfPage
        pdf={pdf}
        page={page}
        scale={scale}
        dpr={dpr}
        baseW={w}
        baseH={h}
        highlights={highlights}
        activeId={active?.id ?? null}
        invert={invert}
        find={find}
        onSize={onSize}
        queue={queue}
        cache={cache}
        scrollRef={scrollRef}
        priority={priority}
        pageColors={smartColors}
        previewing={previewing}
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
  const center = focalPage.current ?? (virtualizer.getVirtualItemForOffset(viewOffset.y + box.h / 2)?.index ?? 0) + 1;
  return (
    <div className="relative h-full">
      <div ref={scrollRef} className="pdf-scroll h-full overflow-auto bg-bg-subtle" onMouseUp={onMouseUp}>
        <div ref={stageRef} className="pdf-scroll-stage">
          <div ref={contentRef} className="relative" style={{ width: contentWidth, height }}>
            {layout === "continuous" ? [...rows.values()].sort((a, b) => a.index - b.index).map((item) => {
              const page = item.index + 1;
              const pageWidth = sizeOf(page).w * scale;
              const x = (contentWidth - pageWidth) / 2;
              const visible = item.start < viewOffset.y + box.h && item.end - GAP > viewOffset.y
                && x < viewOffset.x + box.w && x + pageWidth > viewOffset.x;
              const distance = Math.abs(page - center) / numPages;
              const priority = !visible ? 20 + distance : page === center ? 0 : 10 + distance;
              return (
                <div key={item.key} className="absolute inset-x-0 flex justify-center" style={{ top: item.start, height: item.size }}>
                  {renderPage(page, priority)}
                </div>
              );
            }) : (
              <div key="single" className="absolute inset-x-0 flex justify-center" style={{ top: PAD }}>
                {renderPage(singlePage, 0)}
              </div>
            )}
          </div>
        </div>
      </div>
      <div
        aria-hidden="true"
        className={cn("pdf-zoom-hud pointer-events-none absolute left-1/2 top-4 z-10 -translate-x-1/2 rounded-full bg-surface px-3 py-1.5 text-[12px] font-medium tabular-nums shadow-md", hud === null ? "opacity-0" : "opacity-100")}
      >
        {hud ?? percent}%
      </div>
    </div>
  );
}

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
            <span className={cn("text-[11px] tabular-nums", current === it.index + 1 ? "font-semibold text-accent" : "text-subtle")}>{it.index + 1}</span>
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
  return <canvas ref={ref} className={cn("h-[150px] w-auto max-w-[110px] rounded-[3px] bg-white object-contain shadow-sm ring-1 ring-border", active && "ring-2 ring-accent")} />;
});
