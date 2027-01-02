import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { fileUrl } from "@/services/api";
import type { PDFDocumentProxy } from "@/services/pdf";
import { cn } from "@/utils";
import { PdfRenderQueue } from "./engines/pdf/renderQueue";
import { useReader, type TocItem } from "./store";

const HIDE_AFTER_MS = 1500;
const REVEAL_EDGE_PX = 8;
const THUMB_H = 40;
const PREVIEW_H = 142;
const PREVIEW_DELAY_MS = 65;
/** Location reports during the first moments after opening are the restore, not the reader scrolling. */
const SETTLE_MS = 1000;
/** Minimum gap between jumps while dragging (EPUB re-renders on every jump). */
const JUMP_EVERY_MS = 60;

export function chapterPageTicks(items: TocItem[], total: number) {
  const positions = new Set<number>();
  const visit = (entry: TocItem) => {
    const page = Number(entry.locator);
    if (Number.isInteger(page) && page >= 1 && page <= total) positions.add(page);
    entry.children.forEach(visit);
  };
  items.forEach(visit);
  return [...positions]
    .sort((a, b) => a - b)
    .map((page) => ({
      page,
      progress: (page - 1) / total,
      scrubber: total > 1 ? (page - 1) / (total - 1) : 0,
    }));
}

/** Resolve the active chapter heading at or before `page` from numeric TOC locators. */
export function chapterAtPage(items: TocItem[], page: number): { label: string; page: number } | null {
  let active: { label: string; page: number } | null = null;
  const visit = (entry: TocItem) => {
    const start = Number(entry.locator);
    const label = entry.label.trim();
    if (Number.isInteger(start) && start >= 1 && start <= page && label) {
      if (!active || start >= active.page) active = { label, page: start };
    }
    entry.children.forEach(visit);
  };
  items.forEach(visit);
  return active;
}

function usePdfChapterTicks() {
  const toc = useReader((s) => s.toc);
  const total = useReader((s) => (s.doc?.format === "pdf" ? (s.location?.total ?? 0) : 0));
  return useMemo(() => (total > 0 ? chapterPageTicks(toc, total) : []), [toc, total]);
}

export function ChapterProgressTicks({ surface }: { surface: RefObject<HTMLElement | null> }) {
  const pdfTicks = usePdfChapterTicks();
  const toc = useReader((s) => s.toc);
  const format = useReader((s) => s.doc?.format);
  const [measured, setMeasured] = useState<{ toc: TocItem[]; positions: number[] }>();

  useEffect(() => {
    const host = surface.current;
    if (!host || !toc.length || (format !== "md" && format !== "docx")) return;
    const markdown = format === "md";
    // Word documents render inside the DOCX engine's sandboxed frame.
    const frame = markdown ? null : host.querySelector("iframe");
    const content = markdown
      ? host.querySelector<HTMLElement>(".prose-reader")
      : frame?.contentDocument?.querySelector<HTMLElement>(".bs-docx-wrapper");
    const scroll = markdown ? content?.parentElement?.parentElement : frame?.closest<HTMLElement>("[data-docx-scroll]");
    if (!content || !scroll) return;

    const measure = () => {
      const range = scroll.scrollHeight - scroll.clientHeight;
      const top = scroll.getBoundingClientRect().top - (frame?.getBoundingClientRect().top ?? 0);
      const elements = content.querySelectorAll(markdown ? "h1,h2,h3" : ":scope > section.bs-docx > article p");
      // These offsets mirror the engines' chapter jumps and keep the markers on the scroll scale.
      const positions =
        range > 0
          ? toc.flatMap((entry, index) => {
              const paragraph = /^p(\d+)@0$/.exec(entry.locator ?? "");
              const target = markdown ? elements[index] : paragraph && elements[Number(paragraph[1])];
              if (!target) return [];
              const offset = scroll.scrollTop + target.getBoundingClientRect().top - top - (markdown ? 40 : 16);
              return [Math.min(1, Math.max(0, offset / range))];
            })
          : [];
      setMeasured({ toc, positions: [...new Set(positions)] });
    };
    const resize = new ResizeObserver(measure);
    resize.observe(scroll);
    resize.observe(content);
    return () => resize.disconnect();
  }, [format, surface, toc]);

  const positions = format === "pdf" ? pdfTicks.map((tick) => tick.progress) : measured?.toc === toc ? measured.positions : [];

  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      {positions.map((position) => (
        <div
          key={position}
          className="absolute inset-y-0 w-px bg-fg/60"
          style={{ insetInlineStart: `min(${position * 100}%, calc(100% - 1px))` }}
        />
      ))}
    </div>
  );
}

const previewQueue = new PdfRenderQueue();

function PdfPreview({ pdf, page }: { pdf: PDFDocumentProxy; page: number }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.style.opacity = "0";
    let job: ReturnType<PdfRenderQueue["enqueue"]> | undefined;
    // Keep a single small bitmap and cancel obsolete previews while the thumb is moving.
    const timer = setTimeout(() => {
      job = previewQueue.enqueue(canvas, 30, async (signal) => {
        const target = await pdf.getPage(page);
        if (signal.aborted) return;
        const natural = target.getViewport({ scale: 1 });
        const viewport = target.getViewport({ scale: Math.min(176 / natural.width, 216 / natural.height) });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext("2d");
        if (!context) return;
        const render = target.render({ canvas, canvasContext: context, viewport });
        const cancel = () => render.cancel();
        signal.addEventListener("abort", cancel, { once: true });
        try {
          await render.promise;
          if (!signal.aborted) canvas.style.opacity = "1";
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      });
    }, PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      job?.cancel();
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [pdf, page]);

  return (
    <canvas
      ref={ref}
      className="h-full w-full rounded-xs object-contain opacity-0 transition-opacity duration-(--motion-fast) ease-(--motion-ease)"
    />
  );
}

/**
 * A draggable page thumb on the trailing edge of the reader. It appears while the
 * position changes (scrolling, page turns), shows "page / total" in a bubble,
 * and jumps to the dragged-to page. Engines opt in by implementing `goToPage`.
 */
export function PageScrubber({ surface }: { surface: RefObject<HTMLElement | null> }) {
  const location = useReader((s) => s.location);
  const goToPage = useReader((s) => s.engine?.goToPage);
  const doc = useReader((s) => s.doc);
  const pdf = useReader((s) => s.pdf);
  // The selection bar docks over the lower reader on phones; keep the track out of its way.
  const selecting = useReader((s) => s.selection !== null);
  const chapters = usePdfChapterTicks();
  const page = location?.page;
  const total = location?.total;
  const canScrub = !!goToPage && !!page && !!total && total >= 2;

  const trackRef = useRef<HTMLDivElement>(null);
  const [trackH, setTrackH] = useState(0);
  const [visible, setVisible] = useState(false);
  const [dragPage, setDragPage] = useState<number | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hovering = useRef(false);
  const mountedAt = useRef(Date.now());
  const lastJump = useRef({ at: 0, page: 0 });
  const trailing = useRef<ReturnType<typeof setTimeout>>(undefined);

  const scheduleHide = useCallback(() => {
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (!hovering.current) setVisible(false);
    }, HIDE_AFTER_MS);
  }, []);

  const reveal = useCallback(() => {
    setVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  // Show while the reading position changes.
  useEffect(() => {
    if (!location || Date.now() - mountedAt.current < SETTLE_MS) return;
    reveal();
  }, [location, reveal]);

  useEffect(
    () => () => {
      clearTimeout(hideTimer.current);
      clearTimeout(trailing.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setTrackH(e.contentRect.height));
    ro.observe(el);
    return () => ro.disconnect();
  }, [canScrub]);

  useEffect(() => {
    const host = surface.current;
    if (!host || !canScrub || selecting) return;
    const finePointer = window.matchMedia("(pointer: fine)");
    const onMove = (event: PointerEvent) => {
      if (!finePointer.matches || event.pointerType !== "mouse" || event.buttons !== 0) return;
      // This margin is outside the track and the EPUB frames, even at the smallest book margin.
      const { left, right } = host.getBoundingClientRect();
      const rtl = getComputedStyle(host).direction === "rtl";
      const fromEdge = rtl ? event.clientX - left : right - event.clientX;
      if (fromEdge <= 0 || fromEdge > REVEAL_EDGE_PX) return;
      const track = trackRef.current?.getBoundingClientRect();
      if (track && event.clientY >= track.top && event.clientY < track.bottom) reveal();
    };
    host.addEventListener("pointermove", onMove, { capture: true, passive: true });
    return () => host.removeEventListener("pointermove", onMove, true);
  }, [canScrub, reveal, selecting, surface]);

  if (!canScrub) return null;

  const pageAt = (clientY: number) => {
    const b = trackRef.current!.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientY - b.top - THUMB_H / 2) / Math.max(1, b.height - THUMB_H)));
    return Math.round(f * (total - 1)) + 1;
  };

  const jump = (p: number, force = false) => {
    clearTimeout(trailing.current);
    const now = Date.now();
    if (p === lastJump.current.page && !force) return;
    if (!force && now - lastJump.current.at < JUMP_EVERY_MS) {
      trailing.current = setTimeout(() => jump(p, true), JUMP_EVERY_MS);
      return;
    }
    lastJump.current = { at: now, page: p };
    goToPage(p);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    clearTimeout(hideTimer.current);
    setVisible(true);
    lastJump.current = { at: 0, page };
    const p = pageAt(e.clientY);
    setDragPage(p);
    jump(p);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragPage === null) return;
    const p = pageAt(e.clientY);
    if (p !== dragPage) setDragPage(p);
    jump(p);
  };
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragPage === null) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    jump(dragPage, true);
    setDragPage(null);
    scheduleHide();
  };

  const shown = dragPage ?? page;
  const y = ((shown - 1) / (total - 1)) * Math.max(0, trackH - THUMB_H);
  const dragging = dragPage !== null;
  const shownTrack = (visible || dragging) && !selecting;
  const preview = dragging && (doc?.format === "cbz" || (doc?.format === "pdf" && pdf));
  const previewY = Math.min(Math.max(0, y + (THUMB_H - PREVIEW_H) / 2), Math.max(0, trackH - PREVIEW_H));

  return (
    <div
      className={cn(
        // --reader-chrome-top: the full-screen toolbar while it is revealed over the reader.
        "absolute bottom-3 end-0 top-[calc(0.75rem+var(--reader-chrome-top,0px))] z-30 w-9 touch-none select-none transition-opacity duration-(--motion-normal) ease-(--motion-ease) md:end-2.5 [@media(pointer:fine)]:end-2.5",
        shownTrack ? "opacity-100" : "pointer-events-none opacity-0",
      )}
      role="slider"
      aria-label="Page"
      aria-valuemin={1}
      aria-valuemax={total}
      aria-valuenow={shown}
      aria-valuetext={`${shown} of ${total}`}
      aria-hidden={!shownTrack}
      data-page-scrubber=""
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerEnter={() => {
        hovering.current = true;
        clearTimeout(hideTimer.current);
      }}
      onPointerLeave={() => {
        hovering.current = false;
        if (!dragging) scheduleHide();
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
    >
      <div ref={trackRef} className="relative h-full cursor-pointer">
        <div className="absolute inset-y-0 end-[15px] w-0.5 rounded-full bg-border/80" />
        <div aria-hidden className="pointer-events-none absolute inset-y-5 end-3 w-2">
          {chapters.map((chapter) => (
            <div key={chapter.page} className="absolute h-px w-full bg-fg/60" style={{ top: `${chapter.scrubber * 100}%` }} />
          ))}
        </div>
        {preview && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 end-9 flex w-[102px] flex-col gap-1 rounded-lg border border-border bg-surface p-1.5 text-center text-[12px] font-medium tabular-nums shadow-md"
            style={{ transform: `translateY(${previewY}px)` }}
          >
            <div className="h-[108px] rounded-xs bg-bg-subtle">
              {doc.format === "pdf" && pdf && <PdfPreview key={shown} pdf={pdf} page={shown} />}
              {doc.format === "cbz" && (
                <img
                  key={shown}
                  src={fileUrl.cbzPage(doc.id, shown - 1)}
                  alt=""
                  decoding="async"
                  className="h-full w-full rounded-xs object-contain opacity-0 transition-opacity duration-(--motion-fast) ease-(--motion-ease)"
                  onLoad={(event) => {
                    event.currentTarget.style.opacity = "1";
                  }}
                  onError={() => console.warn("Could not load comic page preview", shown)}
                />
              )}
            </div>
            <span dir="ltr">
              {shown} <span className="text-muted">/ {total}</span>
            </span>
          </div>
        )}
        {/* Only the thumb column takes input; the bubble must not block the page underneath. */}
        <div
          className="pointer-events-none absolute end-0 top-0 flex items-center"
          style={{ height: THUMB_H, transform: `translateY(${y}px)` }}
        >
          {!preview && (
            <div
              className={cn(
                "me-2 whitespace-nowrap rounded-md border border-border bg-surface px-2 py-1 text-[12px] font-medium tabular-nums shadow-md transition-transform duration-(--motion-fast) ease-(--motion-ease)",
                dragging ? "scale-105" : "scale-100",
              )}
            >
              <bdi dir="ltr">
                {shown} <span className="text-muted">/ {total}</span>
              </bdi>
            </div>
          )}
          <div className="grid h-full w-[32px] place-items-center">
            <div
              className={cn(
                "h-full w-1.5 rounded-full bg-accent shadow-sm transition-transform duration-(--motion-fast) ease-(--motion-ease)",
                dragging ? "scale-x-[1.6]" : "scale-x-100",
              )}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
