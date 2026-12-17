import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ChevronLeft, ChevronRight, Presentation } from "lucide-react";
import { Button, Disclosure } from "@/components/ui";
import { errorMessage, isMobile, isTauri } from "@/services/api";
import { useSetting } from "@/stores/settings";
import type { Document } from "@/types";
import { cn } from "@/utils";
import { useReader, type ReaderEngine } from "../store";
import { EngineError, EngineLoading } from "./common";
import { loadPptx, savePptxCover } from "./pptx/deck";
import { PptxSlide, usePptxDeck, type PptxDeck } from "./pptx/slides";

export default function PptxEngine({ doc, initial }: { doc: Document; initial: string | null }) {
  const [error, setError] = useState<string | null>(null);
  const deck = usePptxDeck((s) => s.deck);
  useEffect(() => {
    const controller = new AbortController();
    void loadPptx(doc.id, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) usePptxDeck.setState({ deck: loaded });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.warn("Could not open PowerPoint file", error);
        setError(errorMessage(error));
      });
    return () => {
      controller.abort();
      if (usePptxDeck.getState().deck?.id === doc.id) usePptxDeck.setState({ deck: null });
    };
  }, [doc.id]);

  if (error) return <EngineError message={error} />;
  if (!deck || deck.id !== doc.id) return <EngineLoading />;
  return <SlideReader deck={deck} initial={initial} hasCover={doc.hasCover} />;
}

function SlideReader({ deck, initial, hasCover }: { deck: PptxDeck; initial: string | null; hasCover: boolean }) {
  const layout = useSetting("reading.pptxLayout");
  const [page, setPage] = useState(() => Math.min(deck.total, Math.max(1, Math.round(Number(initial) || 1))));
  const current = useRef(page);
  const [rendered, setRendered] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const presentationActive = useRef(false);
  const fullscreenExit = useRef<(() => Promise<void>) | null>(null);
  const presentationRef = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const scroll = layout === "scroll" && !presenting;
  const slideHeight = Math.max(1, size.width - 32) / deck.aspect;
  const stride = slideHeight + 24;
  const list = useVirtualizer({
    count: scroll ? deck.total : 0,
    getScrollElement: () => viewport.current,
    estimateSize: () => stride,
    paddingEnd: Math.max(0, size.height - stride),
    overscan: 2,
  });

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!scroll || !size.width) return;
    list.measure();
    if (viewport.current) viewport.current.scrollTop = (current.current - 1) * stride;
  }, [list, scroll, size.width, stride]);

  const goTo = useCallback(
    (target: number) => {
      if (!Number.isFinite(target)) return;
      const next = Math.min(deck.total, Math.max(1, Math.round(target)));
      current.current = next;
      setPage(next);
      if (scroll && viewport.current) viewport.current.scrollTop = (next - 1) * stride;
    },
    [deck.total, scroll, stride],
  );

  useEffect(() => {
    const engine: ReaderEngine = {
      goTo: (locator) => goTo(Number(locator)),
      goToPage: goTo,
      goToHighlight: () => {},
      next: () => goTo(current.current + 1),
      prev: () => goTo(current.current - 1),
      bookmarkTarget: () => ({
        locator: String(current.current),
        label: `Slide ${current.current}`,
        sortKey: current.current,
      }),
    };
    useReader.getState().set({ engine });
    return () => {
      if (useReader.getState().engine === engine) useReader.getState().set({ engine: null });
    };
  }, [goTo]);

  useEffect(() => {
    const locator = String(page);
    useReader.getState().set({
      location: {
        locator,
        label: `Slide ${page} of ${deck.total}`,
        page,
        total: deck.total,
        progress: page / deck.total,
        readKey: locator,
      },
    });
  }, [page, deck.total]);

  useEffect(() => {
    if (!rendered || hasCover) return;
    const controller = new AbortController();
    void savePptxCover(deck, controller.signal).catch((error) => {
      if (!controller.signal.aborted) console.warn("Could not save PowerPoint cover", error);
    });
    return () => controller.abort();
  }, [deck, rendered, hasCover]);

  const leavePresentation = useCallback(() => {
    presentationActive.current = false;
    const exit = fullscreenExit.current;
    fullscreenExit.current = null;
    if (exit) void exit().catch((error) => console.warn("Could not exit full screen", error));
    setPresenting(false);
  }, []);

  useEffect(
    () => () => {
      presentationActive.current = false;
      const exit = fullscreenExit.current;
      fullscreenExit.current = null;
      if (exit) void exit().catch((error) => console.warn("Could not exit full screen", error));
    },
    [],
  );

  const startPresentation = async () => {
    const element = presentationRef.current;
    if (!element || presentationActive.current) return;
    presentationActive.current = true;
    setPresenting(true);
    try {
      if (isTauri() && !isMobile()) {
        const appWindow = getCurrentWindow();
        if ((await appWindow.isFullscreen()) || !presentationActive.current) return;
        await appWindow.setFullscreen(true);
        const exit = () => appWindow.setFullscreen(false);
        if (presentationActive.current) fullscreenExit.current = exit;
        else await exit();
      } else if (element.requestFullscreen && !document.fullscreenElement) {
        await element.requestFullscreen();
        const exit = () => (document.fullscreenElement === element ? document.exitFullscreen() : Promise.resolve());
        if (presentationActive.current) fullscreenExit.current = exit;
        else await exit();
      }
    } catch (error) {
      // WebViews without native full screen can still present edge-to-edge in the app.
      console.warn("Could not enter native full screen", error);
    }
  };

  useEffect(() => {
    if (!presenting) return;
    const onKey = (event: KeyboardEvent) => {
      const forward = ["ArrowRight", "ArrowDown", "PageDown", " "].includes(event.key);
      const backward = ["ArrowLeft", "ArrowUp", "PageUp"].includes(event.key);
      if (!forward && !backward && event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") leavePresentation();
      else goTo(current.current + (forward ? 1 : -1));
    };
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) leavePresentation();
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, [presenting, leavePresentation, goTo]);

  const onScroll = () => {
    if (!scroll || !viewport.current || !size.width) return;
    const page = Math.min(deck.total, Math.max(1, Math.round(viewport.current.scrollTop / stride) + 1));
    current.current = page;
    setPage(page);
  };

  const renderSlide = (slide: number) => <PptxSlide key={slide} deck={deck} page={slide} onRender={() => setRendered(true)} />;

  // data-reader-presentation: the reader skips its page-turn transform while this fixed root is
  // inside the animated surface, since a transformed ancestor would re-anchor it.
  return (
    <div
      ref={presentationRef}
      data-reader-presentation={presenting ? "" : undefined}
      className={cn("flex h-full flex-col bg-bg-subtle", presenting && "fixed inset-0 z-[80] bg-black text-white")}
    >
      <div
        ref={viewport}
        dir="ltr"
        onScroll={onScroll}
        className={cn("min-h-0 flex-1", scroll ? "reader-scroll overflow-y-auto" : "overflow-hidden")}
      >
        {scroll ? (
          <div className="relative" style={{ height: list.getTotalSize() }}>
            {list.getVirtualItems().map((item) => (
              <div
                key={item.key}
                className="absolute inset-x-4 overflow-hidden bg-white shadow-sm"
                style={{ top: item.start + 12, height: slideHeight }}
              >
                {renderSlide(item.index + 1)}
              </div>
            ))}
          </div>
        ) : (
          <div
            className={cn("h-full", presenting ? "cursor-pointer" : "p-3 sm:p-4")}
            onClick={presenting ? () => goTo(current.current + 1) : undefined}
          >
            {renderSlide(page)}
          </div>
        )}
      </div>
      <div
        className={cn(
          "flex shrink-0 flex-wrap items-start gap-2 px-3 py-2",
          presenting &&
            "absolute inset-x-0 bottom-0 flex-row-reverse pb-[max(0.5rem,env(safe-area-inset-bottom,0px))] ps-[max(0.75rem,var(--safe-area-inset-start))] pe-[max(0.75rem,var(--safe-area-inset-end))]",
        )}
      >
        {presenting ? (
          <Button size="sm" onClick={leavePresentation}>
            Exit presentation
          </Button>
        ) : (
          <>
            {!scroll && (
              <div className="flex gap-1 md:hidden">
                <Button size="icon-sm" variant="ghost" disabled={page === 1} aria-label="Previous slide" onClick={() => goTo(page - 1)}>
                  <ChevronLeft className="rtl:-scale-x-100" />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={page === deck.total}
                  aria-label="Next slide"
                  onClick={() => goTo(page + 1)}
                >
                  <ChevronRight className="rtl:-scale-x-100" />
                </Button>
              </div>
            )}
            <Button size="sm" onClick={() => void startPresentation()}>
              <Presentation /> Present
            </Button>
            <Disclosure
              title="Speaker notes"
              className="min-w-0 flex-1 basis-full rounded-xl border border-border bg-surface px-3 py-1.5 text-[13px] sm:basis-0"
              headerClassName="text-muted"
            >
              <div className="mt-2 max-h-[25vh] overflow-y-auto whitespace-pre-wrap text-fg">
                {deck.notes[page - 1] || "No speaker notes for this slide."}
              </div>
            </Disclosure>
          </>
        )}
      </div>
    </div>
  );
}
