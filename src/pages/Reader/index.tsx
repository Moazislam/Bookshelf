import { Picker } from "@/components/ui/Picker";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { useLocation, useNavigate, useParams, useSearchParams, useViewTransitionState } from "react-router-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  ChevronLeft,
  ChevronRight,
  Headphones,
  Maximize,
  Minimize,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Search,
  Type,
  ZoomIn,
  ZoomOut,
  Columns2,
  Ellipsis,
  Languages,
  Rows3,
  Moon,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage, isMobile, isTauri } from "@/services/api";
import { listenAndroidVolumeKeys, setAndroidImmersive, setAndroidKeepScreenOn, setAndroidVolumeKeys } from "@/services/androidSystem";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { useSync } from "@/stores/sync";
import { sync } from "@/services/sync";
import { formatSyncedPositionLabel, PositionSyncBar } from "@/features/sync/PositionSyncBar";
import { RemoteReaderState } from "@/features/sync/RemoteReaderState";
import { useReaderSync } from "@/features/sync/useReaderSync";
import { useReader, type ReaderEngine, type ReaderLocation } from "@/features/reading/store";
import {
  clearReadingPosition,
  endPositionSettling,
  flushReadingPosition,
  scheduleReadingPosition,
  setLoadedReadingPosition,
  watchPositionOnExit,
} from "@/features/reading/position";
import { shouldHandleReaderNavigation } from "@/features/reading/cardFocus";
import { useReadingSession } from "@/features/reading/session";
import { useSwipePaging } from "@/features/reading/useSwipePaging";
import {
  mergeTypography,
  READING_LINE_LENGTHS,
  READING_THEME_OPTIONS,
  READING_WIDTH_OPTIONS,
  type ReadingTypography,
  type TypographyValue,
} from "@/features/reading/typography";
import { useBookTypography } from "@/features/reading/useBookTypography";
import { visibleReaderItems } from "@/features/reading/readerDeletion";
import { LeftPanel, RightPanel, SidePanel, useSidePanelWidths, type LeftTab, type RightTab } from "@/features/reading/ReaderPanels";
import { HighlightMotion, HighlightPopover, SelectionPopover } from "@/features/reading/AnnotationPopovers";
import { DefineHost } from "@/features/dictionary/DefineCard";
import { ChapterProgressTicks, PageScrubber } from "@/features/reading/PageScrubber";
import { useDefine } from "@/features/dictionary/store";
import { TranslateCard, openTranslate } from "@/features/translate/TranslateCard";
import { AssistantView } from "@/features/assistant/AssistantView";
import { InspectCard } from "@/features/assistant/InspectCard";
import { useAssistant } from "@/features/assistant/store";
import { ReadAloudBar } from "@/features/readAloud/ReadAloudBar";
import { useReadAloud } from "@/features/readAloud/useReadAloud";
import { PdfEngine, type ZoomMode } from "@/features/reading/engines/PdfEngine";
import { PdfDisplayControls, PdfHistoryControls, PdfPageBox } from "@/features/reading/engines/pdf/PdfReaderControls";
import { EpubEngine } from "@/features/reading/engines/EpubEngine";
import { TextEngine } from "@/features/reading/engines/TextEngine";
import { ComicEngine } from "@/features/reading/engines/ComicEngine";
import {
  EngineError,
  EngineLoading,
  ReaderRetry,
  ReadingTypographyContext,
  readingPalette,
  useGlobalTypography,
  useReadingPalette,
} from "@/features/reading/engines/common";
import {
  Dialog,
  DialogContent,
  Button,
  EmptyState,
  IconButton,
  ResponsivePopover,
  SegmentedControl,
  Slider,
  Switch,
  Textarea,
  Tooltip,
} from "@/components/ui";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { ThemeToggle } from "@/components/layout/TopBar";
import { EyeComfortToggle } from "@/components/layout/EyeComfort";
import { relinkDocument } from "@/features/documents/actions";
import { useShortcut } from "@/hooks";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn, isTypingTarget } from "@/utils";
import type { Document as BookDocument } from "@/types";
import { CaptionStrip, WindowControls, dragRegion, ownTitleBar } from "@/components/layout/WindowControls";
import { FinishedCard } from "./FinishedCard";
import { PdfMarginControls } from "./PdfMarginControls";
import { arrowTurn, readingRtlNow } from "./readerKeys";
import { motionTiming } from "@/utils/motion";

const DocxEngine = lazy(() => import("@/features/reading/engines/DocxEngine").then((m) => ({ default: m.DocxEngine })));
const PptxEngine = lazy(() => import("@/features/reading/engines/PptxEngine"));

function TypographyPopover({
  format,
  onPresent,
  book,
  defaults,
  effective,
}: {
  format: BookDocument["format"];
  onPresent: () => void;
  book: ReturnType<typeof useBookTypography>;
  defaults: ReadingTypography;
  effective: ReadingTypography;
}) {
  const v = useSettings((s) => s.values);
  const set = useSettings((s) => s.set);
  const engine = useReader((s) => s.engine);
  const bookId = useReader((s) => s.doc?.id);
  const hasOverrides = Object.keys(book.overrides).length > 0;
  const [scope, setScope] = useState<"book" | "all">(hasOverrides ? "book" : "all");
  const autoPalette = useReadingPalette("auto");
  const typography = scope === "book" ? effective : defaults;
  const edit = <K extends keyof ReadingTypography>(field: K, value: TypographyValue<K>) => {
    if (scope === "book") book.setOverride(field, value);
    else set(`reading.${field}`, value);
  };
  if (format === "pdf") {
    return (
      <div className="w-full space-y-4 text-[13px] md:w-64">
        <div>
          <div className="mb-2 text-[12px] font-medium text-subtle">Layout</div>
          <SegmentedControl
            value={v["reading.pdfLayout"]}
            onChange={(x) => set("reading.pdfLayout", x)}
            options={[
              {
                value: "continuous",
                label: (
                  <>
                    <Rows3 /> Continuous
                  </>
                ),
              },
              {
                value: "single",
                label: (
                  <>
                    <Columns2 /> Single page
                  </>
                ),
              },
            ]}
          />
        </div>
        {bookId && <PdfMarginControls key={bookId} bookId={bookId} />}
        <PdfDisplayControls engine={engine} onPresent={onPresent} canPrint={!isMobile()} />
        <label className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <Moon className="size-3.5 text-muted" /> Dark pages in dark mode
          </span>
          <Switch checked={v["reading.pdfDarkInvert"]} onChange={(x) => set("reading.pdfDarkInvert", x)} label="Dark pages in dark mode" />
        </label>
        {v["reading.pdfDarkInvert"] && (
          <label className="flex items-center justify-between gap-3">
            <span>Dark page style</span>
            <Picker
              title="Dark page style"
              className="w-28 gap-1 md:h-8"
              value={v["reading.pdfDarkMode"]}
              onChange={(mode) => set("reading.pdfDarkMode", mode)}
              options={[
                { id: "invert", label: "Invert" },
                { id: "smart", label: "Smart" },
              ]}
            />
          </label>
        )}
      </div>
    );
  }
  if (format === "cbz") {
    return (
      <div className="w-full space-y-4 text-[13px] md:w-64">
        <div>
          <div className="mb-2 text-[12px] font-medium text-subtle">Fit</div>
          <SegmentedControl
            value={v["reading.comicFit"]}
            onChange={(x) => set("reading.comicFit", x)}
            options={[
              { value: "height", label: "Height" },
              { value: "width", label: "Width" },
              { value: "both", label: "Page" },
            ]}
          />
        </div>
        <label className="flex items-center justify-between">
          Two-page spread
          <Switch checked={v["reading.comicSpread"]} onChange={(x) => set("reading.comicSpread", x)} label="Two-page spread" />
        </label>
      </div>
    );
  }
  if (format === "pptx") {
    return (
      <div className="w-full text-[13px] md:w-64">
        <div className="mb-2 text-[12px] font-medium text-subtle">Layout</div>
        <SegmentedControl
          value={v["reading.pptxLayout"]}
          onChange={(x) => set("reading.pptxLayout", x)}
          options={[
            { value: "single", label: "Single slide" },
            { value: "scroll", label: "Vertical scroll" },
          ]}
        />
      </div>
    );
  }
  return (
    <div className="w-full space-y-4 text-[13px] md:w-72">
      <div className="flex flex-wrap items-center justify-between gap-2" role="group" aria-label="Reading settings scope">
        <SegmentedControl
          value={scope}
          onChange={setScope}
          options={[
            { value: "book", label: "This book" },
            { value: "all", label: "All books" },
          ]}
        />
        {hasOverrides && (
          <Button variant="ghost" size="sm" onClick={book.resetOverrides} className="max-md:min-h-11">
            Reset to defaults
          </Button>
        )}
      </div>
      <div>
        <div className="mb-2 text-[12px] font-medium text-subtle">Theme</div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(2.75rem,1fr))] gap-2" role="group" aria-label="Reading theme">
          {READING_THEME_OPTIONS.map(({ value, label }) => {
            const { bg, fg } = value === "auto" ? autoPalette : readingPalette(value);
            const selected = typography.theme === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={selected}
                aria-label={label}
                title={label}
                onClick={() => edit("theme", value)}
                className={cn(
                  "flex min-h-12 flex-col items-center justify-center rounded-md border px-0.5 text-center text-[11px] leading-tight font-medium whitespace-nowrap max-md:min-w-11",
                  selected ? "border-accent ring-2 ring-accent/30" : "border-border",
                )}
                style={{ background: bg, color: fg }}
              >
                <span aria-hidden="true" className="font-serif text-[15px]">
                  Aa
                </span>
                {value === "true-black" ? "Black" : label /* "True black" does not fit the swatch */}
              </button>
            );
          })}
        </div>
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-[12px] font-medium text-subtle">Font</span>
        <Picker
          title="Font"
          className="w-full md:h-8"
          value={typography.font === "publisher" && format !== "epub" ? "literata" : typography.font}
          onChange={(font) => edit("font", font)}
          options={[
            { id: "literata", label: "Literata" },
            { id: "serif", label: "Source Serif" },
            { id: "sans", label: "Inter (sans-serif)" },
            ...(format === "epub" ? [{ id: "publisher" as const, label: "Publisher default" }] : []),
          ]}
        />
      </label>
      <div>
        <div className="mb-1.5 flex justify-between text-[12px] font-medium text-subtle">
          <span>Size</span>
          <span className="tabular-nums">{typography.fontSize}%</span>
        </div>
        <Slider steps value={typography.fontSize} min={70} max={200} step={5} onChange={(x) => edit("fontSize", x)} label="Font size" />
      </div>
      <div>
        <div className="mb-1.5 flex justify-between text-[12px] font-medium text-subtle">
          <span>Line spacing</span>
          <span className="tabular-nums">{typography.lineHeight.toFixed(2)}</span>
        </div>
        <Slider
          steps
          value={typography.lineHeight}
          min={1.2}
          max={2.4}
          step={0.05}
          onChange={(x) => edit("lineHeight", x)}
          label="Line spacing"
        />
      </div>
      <div>
        <div className="mb-1.5 flex justify-between text-[12px] font-medium text-subtle">
          <span>Line length</span>
          <span>{READING_LINE_LENGTHS[typography.width]} characters</span>
        </div>
        <SegmentedControl value={typography.width} onChange={(x) => edit("width", x)} options={READING_WIDTH_OPTIONS} />
      </div>
      <div>
        <SegmentedControl
          size="sm"
          value={typography.align}
          onChange={(x) => edit("align", x)}
          options={[
            { value: "left", label: "Left" },
            { value: "justify", label: "Justify" },
          ]}
        />
      </div>
      {format === "epub" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <span className="text-[12px] font-medium text-subtle">EPUB layout</span>
          <SegmentedControl
            size="sm"
            value={v["reading.epubFlow"]}
            onChange={(x) => set("reading.epubFlow", x)}
            options={[
              { value: "paginated", label: "Pages" },
              { value: "scrolled", label: "Scroll" },
            ]}
          />
        </div>
      )}
    </div>
  );
}

type PdfZoom = { zoom: ZoomMode; percent: number };

function PdfZoomControls({ state }: { state: PdfZoom }) {
  const engine = useReader((s) => s.engine);
  const setZoom = (z: ZoomMode) => window.dispatchEvent(new CustomEvent("bookshelf:set-pdf-zoom", { detail: z }));
  const presets = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 8, 16];
  const custom = typeof state.zoom === "number" && !presets.includes(state.zoom);
  return (
    <div data-tour="reader-zoom" className="flex items-center gap-0.5">
      <IconButton label="Zoom out" shortcut="Ctrl+-" onClick={() => engine?.zoom?.(-1)}>
        <ZoomOut />
      </IconButton>
      <Picker
        title="Zoom"
        value={state.zoom}
        onChange={setZoom}
        className="w-[104px] gap-1 px-2 text-[12px] md:h-7"
        options={[
          { id: "fit-width", label: "Fit width" },
          { id: "fit-page", label: "Fit page" },
          ...(custom ? [{ id: state.zoom, label: String(state.percent) + "%" }] : []),
          ...presets.map((id) => ({ id, label: String(id * 100) + "%" })),
        ]}
      />
      <IconButton label="Zoom in" shortcut="Ctrl+=" onClick={() => engine?.zoom?.(1)}>
        <ZoomIn />
      </IconButton>
    </div>
  );
}

function ReaderMenuRow({
  icon: Icon,
  children,
  onClick,
  directional,
}: {
  icon: typeof PanelLeft;
  children: string;
  onClick: () => void;
  directional?: boolean;
}) {
  return (
    <Button
      variant="ghost"
      className="h-auto min-h-[52px] w-full justify-start gap-3 whitespace-normal rounded-xl px-3 py-3 text-start text-base text-fg [&_svg]:size-5"
      onClick={onClick}
    >
      <Icon className={cn(directional && "rtl:-scale-x-100")} />
      {children}
    </Button>
  );
}

export function ReaderPage() {
  const { id } = useParams();
  const { state } = useLocation();
  const reducedMotion = useReducedMotion();
  const transitioning = useViewTransitionState(`/read/${id}`);
  const fade = state?.fromBookCover && !reducedMotion && !document.startViewTransition;
  return (
    <div
      className={cn("h-full bg-bg", fade && "reader-route-fade")}
      style={{ viewTransitionName: transitioning && !reducedMotion ? "reader-cover" : undefined }}
    >
      <ReaderContent />
    </div>
  );
}

function usePageTurnMotion(surface: RefObject<HTMLDivElement | null>, mode: "slide" | "fade" | "none", epub: boolean) {
  useLayoutEffect(() => {
    const host = surface.current;
    if (mode === "none" || !host?.animate) return;
    let animation: Animation | undefined;
    let frame = 0;
    let pending: { direction: 1 | -1; from: ReaderLocation; at: number } | undefined;
    let restore: (() => void) | undefined;

    const cancel = () => {
      cancelAnimationFrame(frame);
      animation?.cancel();
      pending = undefined;
    };
    const watchEngine = (engine: ReaderEngine | null) => {
      restore?.();
      restore = undefined;
      if (!engine) return;
      // Swipe, keyboard and Android volume paging all use the registered engine methods.
      const { next, prev, goTo, goToPage, goToHighlight } = engine;
      const turn = (direction: 1 | -1, run: () => void) => {
        cancel();
        const from = useReader.getState().location;
        if (from) pending = { direction, from, at: performance.now() };
        run.call(engine);
      };
      engine.next = () => turn(1, next);
      engine.prev = () => turn(-1, prev);
      engine.goTo = (locator) => {
        cancel();
        goTo.call(engine, locator);
      };
      if (goToPage)
        engine.goToPage = (page) => {
          cancel();
          goToPage.call(engine, page);
        };
      engine.goToHighlight = (highlight) => {
        cancel();
        goToHighlight.call(engine, highlight);
      };
      restore = () => Object.assign(engine, { next, prev, goTo, goToHighlight, ...(goToPage && { goToPage }) });
    };

    watchEngine(useReader.getState().engine);
    const unsubscribe = useReader.subscribe((current, previous) => {
      if (current.engine !== previous.engine) watchEngine(current.engine);
      const location = current.location;
      if (!pending || !location || location === previous.location) return;
      if (performance.now() - pending.at > 1200) {
        pending = undefined;
        return;
      }
      const { direction, from } = pending;
      if (epub ? location.locator === from.locator : location.page === from.page) return;
      pending = undefined;
      // A fixed presentation root inside the surface would re-anchor to a transformed ancestor.
      if (host.querySelector("[data-reader-presentation]")) return;
      frame = requestAnimationFrame(() => {
        const bookBody = epub ? host.querySelector("iframe")?.contentDocument?.body : undefined;
        // Non-EPUB engines pin their page area's dir to the book's direction, not the app's.
        const content = bookBody ?? host.querySelector<HTMLElement>("[dir]") ?? host;
        const rtl = content.ownerDocument.defaultView?.getComputedStyle(content).direction === "rtl";
        animation = host.animate(
          mode === "fade"
            ? [{ opacity: 0.55 }, { opacity: 1 }]
            : [
                { transform: `translateX(${direction * (rtl ? -16 : 16)}px)`, opacity: 0.65 },
                { transform: "translateX(0)", opacity: 1 },
              ],
          motionTiming(host),
        );
      });
    });
    // Leave the viewport at its natural geometry as soon as a new gesture starts.
    host.addEventListener("pointerdown", cancel, true);
    host.addEventListener("wheel", cancel, { capture: true, passive: true });
    return () => {
      cancel();
      unsubscribe();
      restore?.();
      host.removeEventListener("pointerdown", cancel, true);
      host.removeEventListener("wheel", cancel, true);
    };
  }, [surface, mode, epub]);
}

/** Height of an element that can mount late or toggle `hidden` (which measures 0). */
function useMeasuredHeight() {
  const [height, setHeight] = useState(0);
  const ref = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    setHeight(element.offsetHeight);
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, height] as const;
}

const openOverlay =
  "dialog[open], :is([role='dialog'], [role='alertdialog'], [role='menu']):not([data-state='closed']), [data-reader-annotation]";

function useAutoHideChrome(enabled: boolean, surface: RefObject<HTMLDivElement | null>, onFrameMouseMove?: (y: number) => void) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    setHidden(false);
    if (!enabled && !onFrameMouseMove) return;
    let idle: ReturnType<typeof setTimeout>;
    let isHidden = false;
    let blocked = false;
    const setVisibility = (next: boolean) => {
      isHidden = next;
      setHidden(next);
    };
    const arm = () => {
      clearTimeout(idle);
      if (enabled && !blocked)
        idle = setTimeout(() => {
          // A native select menu does not create a detectable dialog in the document, and the
          // focused page field must stay visible; focusout re-arms the timer.
          const focused = document.activeElement;
          if (!(focused instanceof HTMLSelectElement) && !focused?.closest("[data-reader-footer]")) setVisibility(true);
        }, 3000);
    };
    const reveal = () => {
      if (isHidden) setVisibility(false);
      arm();
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const frame = (event.target as Node | null)?.ownerDocument?.defaultView?.frameElement;
      const y = event.clientY + (frame?.getBoundingClientRect().top ?? 0);
      if (frame) onFrameMouseMove?.(y);
      if (enabled && (!isHidden || y < 32 || y > window.innerHeight - 32)) reveal();
    };
    const checkOverlays = () => {
      if (!enabled) return;
      const next = Boolean(document.querySelector(openOverlay));
      if (next === blocked) return;
      blocked = next;
      reveal();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab") reveal();
    };

    // Mouse events stay inside same-origin reading frames.
    const frames = new Map<HTMLIFrameElement, () => void>();
    const syncFrames = () => {
      const host = surface.current;
      for (const [frame, remove] of frames) {
        if (host?.contains(frame)) continue;
        remove();
        frames.delete(frame);
      }
      for (const frame of host?.querySelectorAll("iframe") ?? []) {
        if (frames.has(frame)) continue;
        let contents: Document | null = null;
        const bind = () => {
          contents?.removeEventListener("pointermove", onMove);
          contents = frame.contentDocument;
          contents?.addEventListener("pointermove", onMove, { passive: true });
        };
        bind();
        frame.addEventListener("load", bind);
        frames.set(frame, () => {
          frame.removeEventListener("load", bind);
          contents?.removeEventListener("pointermove", onMove);
        });
      }
    };
    const observer = new MutationObserver(() => {
      checkOverlays();
      syncFrames();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state", "open"] });
    checkOverlays();
    syncFrames();
    arm();
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("focusout", arm);
    return () => {
      clearTimeout(idle);
      observer.disconnect();
      frames.forEach((remove) => remove());
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("focusout", arm);
    };
  }, [enabled, surface, onFrameMouseMove]);
  return enabled && hidden;
}

function ReaderContent() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { key: routeKey } = useLocation();
  const routeQuery = params.get("q");
  const routeLocator = params.get("loc");
  const navigate = useNavigate();
  const fromStore = useLibrary((s) => (id ? s.byId[id] : undefined));
  const loaded = useLibrary((s) => s.loaded);
  const reset = useReader((s) => s.reset);
  const set = useReader((s) => s.set);
  const engine = useReader((s) => s.engine);
  const location = useReader((s) => s.location);
  const bookmarks = useReader((s) => s.bookmarks);
  const finished = useReader((s) => s.finished);
  const epubFlow = useSettings((s) => s.values["reading.epubFlow"]);
  const pdfLayout = useSettings((s) => s.values["reading.pdfLayout"]);
  const pptxLayout = useSettings((s) => s.values["reading.pptxLayout"]);
  const pageTurn = useSettings((s) => s.values["reading.pageTurn"]);
  const autoHideChrome = useSettings((s) => s.values["reading.autoHideChrome"]);
  const keepScreenOn = useSettings((s) => s.values["reading.keepScreenOn"]);
  const volumeKeys = useSettings((s) => s.values["reading.volumeKeys"]);
  const assistantEnabled = useSettings((s) => s.values["assistant.enabled"]);
  const phone = usePhoneLayout();
  const touchReader = phone || isMobile();
  const reducedMotion = useReducedMotion();
  const surface = useRef<HTMLDivElement>(null);
  const ribbon = useRef<HTMLSpanElement>(null);
  const ribbonAnimation = useRef<Animation>(undefined);

  const [doc, setDoc] = useState<BookDocument | null>(null);
  const [initial, setInitial] = useState<string | null | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const [error, setError] = useState<string | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const askTrigger = useRef<HTMLButtonElement>(null);
  const [lookupText, setLookupText] = useState("");
  const [leftOpen, setLeftOpen] = useState(() => localStorage.getItem("bookshelf.reader.left") !== "0");
  const [rightOpen, setRightOpen] = useState(() => localStorage.getItem("bookshelf.reader.right") === "1");
  const [leftTab, setLeftTab] = useState<LeftTab>("contents");
  const [rightTab, setRightTab] = useState<RightTab>("highlights");
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const [phonePanel, setPhonePanel] = useState<"left" | "right" | null>(null);
  const [menu, setMenu] = useState<"actions" | "display" | null>(null);
  const [desktopDisplay, setDesktopDisplay] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [pdfZoom, setPdfZoom] = useState<PdfZoom>({ zoom: "fit-width", percent: 100 });
  const docId = doc?.id;
  const bookTypography = useBookTypography(docId === id && !doc?.remoteOnly && !doc?.missing ? id : undefined);
  const defaults = useGlobalTypography();
  const typography = useMemo(() => {
    const effective = mergeTypography(defaults, bookTypography.overrides);
    // Only EPUB has an embedded publisher font option.
    return effective.font === "publisher" && doc?.format !== "epub" ? { ...effective, font: "literata" as const } : effective;
  }, [defaults, bookTypography.overrides, doc?.format]);
  const palette = useReadingPalette(typography.theme);

  const shownLeft = phone ? phonePanel === "left" : leftOpen;
  const shownRight = phone ? phonePanel === "right" : rightOpen;
  const leftPanelOpen = shownLeft && !fullscreen && !immersive && !presenting;
  const rightPanelOpen = shownRight && !fullscreen && !immersive && !presenting;
  const panelWidths = useSidePanelWidths(leftPanelOpen, rightPanelOpen);
  const [headerRef, headerHeight] = useMeasuredHeight();
  const [footerRef, footerHeight] = useMeasuredHeight();
  const showLeft = (open: boolean) => (phone ? setPhonePanel(open ? "left" : null) : setLeftOpen(open));
  const showRight = (open: boolean) => (phone ? setPhonePanel(open ? "right" : null) : setRightOpen(open));

  const readerReady = Boolean(
    doc && doc.id === id && !doc.remoteOnly && !doc.missing && !error && initial !== undefined && bookTypography.ready,
  );
  const { syncedPosition, barDismissed, dismissBar, clearSyncedPosition } = useReaderSync(docId, readerReady);
  const readAloud = useReadAloud(readerReady ? id : undefined);
  const { open: readAloudOpen, close: closeReadAloud } = readAloud;
  const readAloudSource = engine?.readAloud;
  useBackHandler(readAloudOpen, closeReadAloud, BackPriority.readAloud);
  const volumePagingEnabled = readerReady && Boolean(engine) && volumeKeys && isMobile();
  const toggleImmersive = useCallback(() => {
    setPhonePanel(null);
    setImmersive((on) => !on);
  }, []);
  const paginated =
    (doc?.format === "epub" && epubFlow === "paginated") ||
    doc?.format === "cbz" ||
    (doc?.format === "pptx" && pptxLayout === "single") ||
    (doc?.format === "pdf" && pdfLayout === "single");
  usePageTurnMotion(surface, readerReady && paginated && !reducedMotion ? pageTurn : "none", doc?.format === "epub");
  const updateFullscreenChrome = useCallback((y: number) => setChromeHidden(y > 70), []);
  const idleChromeHidden = useAutoHideChrome(
    readerReady && autoHideChrome && !touchReader && !fullscreen && !shownLeft && !shownRight && !menu && !assistantOpen,
    surface,
    fullscreen && doc?.format === "docx" ? updateFullscreenChrome : undefined,
  );
  useSwipePaging(surface, {
    active: (touchReader || presenting) && readerReady && (!phone || !phonePanel) && !menu,
    paginated: paginated || presenting,
    epub: doc?.format === "epub",
    framed: doc?.format === "epub" || doc?.format === "docx",
    pdf: doc?.format === "pdf",
    slide: pageTurn === "slide" && !reducedMotion,
    rtl: () => readingRtlNow(doc?.format, surface.current, presenting),
    onCenterTap: presenting ? () => {} : toggleImmersive,
  });

  useEffect(() => {
    if (!immersive && !presenting) return;
    void setAndroidImmersive(true);
    return () => {
      void setAndroidImmersive(false);
    };
  }, [immersive, presenting]);

  useEffect(() => {
    if (!readerReady || !keepScreenOn) return;
    void setAndroidKeepScreenOn(true);
    return () => {
      void setAndroidKeepScreenOn(false);
    };
  }, [readerReady, keepScreenOn]);

  useEffect(() => {
    if (!volumePagingEnabled) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void listenAndroidVolumeKeys((direction) => {
      endPositionSettling();
      useReader.getState().engine?.[direction]();
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else {
          stop = unlisten;
          void setAndroidVolumeKeys(true);
        }
      })
      .catch((e) => console.warn("Could not listen for reader volume keys", e));
    return () => {
      disposed = true;
      stop?.();
      void setAndroidVolumeKeys(false);
    };
  }, [volumePagingEnabled]);

  useEffect(() => {
    const onZoom = (event: Event) => setPdfZoom((event as CustomEvent<PdfZoom>).detail);
    window.addEventListener("bookshelf:pdf-zoom", onZoom);
    return () => window.removeEventListener("bookshelf:pdf-zoom", onZoom);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("bookshelf.reader.left", leftOpen ? "1" : "0");
      localStorage.setItem("bookshelf.reader.right", rightOpen ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [leftOpen, rightOpen]);

  // Open the book automatically once a remote-only download finishes.
  const storeHasLocalFile = Boolean(fromStore && !fromStore.remoteOnly && !fromStore.missing);
  useEffect(() => {
    if (doc?.id === id && doc?.remoteOnly && storeHasLocalFile) {
      retry();
    }
  }, [doc?.id, doc?.remoteOnly, id, retry, storeHasLocalFile]);

  // Load document, annotations and the starting location.
  useEffect(() => {
    if (!id || !loaded) return;
    let alive = true;
    setInitial(undefined);
    setError(null);
    clearSyncedPosition();
    setImmersive(false);
    setPhonePanel(null);
    setMenu(null);
    setDesktopDisplay(false);
    setPresenting(false);
    (async () => {
      const d = fromStore ?? (await api.getDocument(id));
      if (!alive) return;
      if (d.remoteOnly || d.missing) {
        setDoc(d);
        return;
      }
      reset(d);
      setDoc(d);
      const [loadedHighlights, bm, pos] = await Promise.all([
        api.listHighlights(d.id),
        api.listBookmarks(d.id),
        api.getReadingPosition(d.id),
      ]);
      if (!alive) return;
      const highlights = visibleReaderItems(loadedHighlights);
      set({ highlights, bookmarks: visibleReaderItems(bm) });
      const hlId = params.get("hl");
      const hl = hlId ? highlights.find((h) => h.id === hlId) : undefined;
      if (routeQuery && d.format !== "pdf") {
        set({ findQuery: routeQuery });
        setLeftTab("search");
        setPhonePanel("left");
      }
      setLoadedReadingPosition(d.id, pos?.locator ?? null, { adoptFirst: !(routeLocator || hl) });
      setInitial(routeLocator ?? (hl ? hl.locator : null) ?? pos?.locator ?? null);
      if (!routeLocator && !hl && pos && useSync.getState().status?.enabled) {
        void (async () => {
          const info = await sync.positionInfo(d.id).catch(() => null);
          const device = info?.device ?? (await sync.positionDevice(d.id).catch(() => null));
          if (!alive || !device) return;
          const prevLoc = info?.previousLocator;
          const prevProg = info?.previousProgress;
          if (prevLoc && prevLoc !== pos.locator && prevProg != null) {
            const backPct = Math.round(prevProg * 100);
            toast(`Continued from ${device}`, {
              duration: 8000,
              action: {
                label: `Back to ${backPct}%`,
                onClick: () => {
                  setLoadedReadingPosition(d.id, prevLoc);
                  useReader.getState().engine?.goTo(prevLoc);
                  void sync.clearPositionUndo(d.id).catch(() => {});
                },
              },
            });
          } else {
            toast(`Continued from ${device}`, { duration: 4000 });
          }
        })();
      }
      if (hl)
        setTimeout(() => {
          if (alive) useReader.getState().engine?.goToHighlight(hl);
        }, 900);
      await api.markDocumentOpened(d.id);
      const fresh = await api.getDocument(d.id);
      useLibrary.getState().upsertDocuments([fresh]);
    })().catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, loaded, attempt]);

  useReadingSession(doc && doc.id === id && !doc.remoteOnly && !doc.missing ? doc.id : undefined);

  // Persist position (debounced) and keep progress in the library store fresh.
  useEffect(() => {
    if (readerReady && docId && location) scheduleReadingPosition(docId, location.locator, location.progress);
  }, [docId, location, readerReady]);
  useEffect(() => {
    const stop = id ? watchPositionOnExit(id) : undefined;
    return () => {
      stop?.();
      const saved = id ? flushReadingPosition(id).catch(() => {}) : undefined;
      reset(null);
      void Promise.resolve(saved)
        .finally(() => {
          if (id) clearReadingPosition(id);
        })
        .then(() => useLibrary.getState().refreshDocuments())
        .catch(() => {});
    };
  }, [id, reset]);

  const currentBookmark = bookmarks.find((b) => {
    const t = engine?.bookmarkTarget();
    return t && b.locator === t.locator;
  });

  // The running ribbon animation owns the icon's opacity: stop it once the page it marked is gone.
  const bookmarkLocator = engine?.bookmarkTarget()?.locator;
  useEffect(() => () => ribbonAnimation.current?.cancel(), [id, reducedMotion, bookmarkLocator]);
  const toggleBookmark = useCallback(async () => {
    if (!doc || !engine) return;
    const t = engine.bookmarkTarget();
    if (!t) return;
    const existing = useReader.getState().bookmarks.find((b) => b.locator === t.locator);
    const moveRibbon = (added: boolean) => {
      const current = useReader.getState();
      const icon = ribbon.current;
      if (
        window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
        !icon?.animate ||
        current.doc?.id !== doc.id ||
        current.engine?.bookmarkTarget()?.locator !== t.locator
      )
        return;
      const lifted = { transform: "translateY(-8px)", opacity: 0 };
      const dropped = { transform: "translateY(0)", opacity: 1 };
      ribbonAnimation.current?.cancel();
      ribbonAnimation.current = icon.animate(added ? [lifted, dropped] : [dropped, lifted], motionTiming(icon));
    };
    try {
      if (existing) {
        await api.deleteBookmark(existing.id);
        moveRibbon(false);
        set({ bookmarks: useReader.getState().bookmarks.filter((b) => b.id !== existing.id) });
        toast("Bookmark removed");
      } else {
        const b = await api.createBookmark({ documentId: doc.id, locator: t.locator, label: t.label, sortKey: t.sortKey });
        moveRibbon(true);
        set({ bookmarks: [...useReader.getState().bookmarks, b].sort((a, c) => a.sortKey - c.sortKey) });
        toast.success("Bookmarked", { description: t.label });
      }
    } catch (e) {
      toast.error("Could not update bookmark", { description: errorMessage(e) });
    }
  }, [doc, engine, set]);

  const toggleFullscreen = useCallback(async () => {
    if (touchReader) return toggleImmersive();
    const next = !fullscreen;
    setFullscreen(next);
    setChromeHidden(next);
    if (isTauri())
      await getCurrentWindow()
        .setFullscreen(next)
        .catch(() => {});
    else if (next) document.documentElement.requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }, [fullscreen, touchReader, toggleImmersive]);

  useEffect(() => {
    if (!presenting || fullscreen || isMobile()) return;
    const root = document.documentElement;
    if (isTauri()) {
      const win = getCurrentWindow();
      const enter = win.setFullscreen(true).catch((e) => console.warn("Could not enter PDF presentation full screen", e));
      return () => {
        void enter.then(() => win.setFullscreen(false)).catch((e) => console.warn("Could not leave PDF presentation full screen", e));
      };
    }
    if (!root.requestFullscreen || document.fullscreenElement) return;
    const enter = root.requestFullscreen().catch((e) => console.warn("Could not enter PDF presentation full screen", e));
    const onChange = () => {
      if (!document.fullscreenElement) setPresenting(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      void enter
        .then(() => {
          if (document.fullscreenElement === root) return document.exitFullscreen();
        })
        .catch((e) => console.warn("Could not leave PDF presentation full screen", e));
    };
  }, [presenting, fullscreen]);

  // Keyboard navigation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!shouldHandleReaderNavigation(e)) return;
      const eng = useReader.getState().engine;
      if (!eng) return;
      if (
        doc?.format === "pdf" &&
        !isMobile() &&
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        ["ArrowLeft", "ArrowRight"].includes(e.key)
      ) {
        e.preventDefault();
        eng.history?.[e.key === "ArrowLeft" ? "back" : "forward"]?.();
        return;
      }
      if (presenting) {
        if (e.key === "Escape") setPresenting(false);
        else if (["ArrowRight", "ArrowDown", "PageDown"].includes(e.key) || (e.key === " " && !e.shiftKey)) eng.next();
        else if (["ArrowLeft", "ArrowUp", "PageUp"].includes(e.key) || e.key === " ") eng.prev();
        else return;
        e.preventDefault();
        return;
      }
      if (doc?.format === "pdf" && eng.rotate && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        if (!e.repeat) eng.rotate(e.shiftKey ? -1 : 1);
        return;
      }
      const rtl = readingRtlNow(doc?.format, surface.current, presenting);
      const turn =
        arrowTurn(e.key, rtl) ??
        (e.key === "PageDown" ||
        (e.key === " " && !e.shiftKey && (doc?.format === "epub" || doc?.format === "cbz" || doc?.format === "pptx"))
          ? "next"
          : e.key === "PageUp"
            ? "prev"
            : undefined);
      if (turn) {
        if (
          doc?.format === "pdf" &&
          ["ArrowLeft", "ArrowRight"].includes(e.key) &&
          useSettings.getState().values["reading.pdfLayout"] === "continuous"
        )
          return;
        e.preventDefault();
        // Mid-slide, the key turn waits for the animation instead of racing its scroll.
        if (eng.swipe?.busy()) eng.swipe.turn(turn === "next" ? 1 : -1);
        else eng[turn]();
      } else if (e.key === "Escape") {
        const st = useReader.getState();
        if (st.selection || st.activeHighlight) set({ selection: null, activeHighlight: null });
        else if (immersive) setImmersive(false);
        else if (fullscreen) void toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc?.format, fullscreen, immersive, presenting, toggleFullscreen, set]);

  const readerShortcut = (action: () => void) => (event: KeyboardEvent) => {
    if (doc?.format !== "pdf" || !isTypingTarget(event)) action();
  };
  const shortcutOptions = { allowInInputs: doc?.format !== "pdf", enabled: !presenting };
  useShortcut(
    "readerLeftPanel",
    readerShortcut(() => showLeft(!shownLeft)),
    shortcutOptions,
  );
  useShortcut(
    "readerRightPanel",
    readerShortcut(() => showRight(!shownRight)),
    shortcutOptions,
  );
  useShortcut(
    "readerBookmark",
    readerShortcut(() => void toggleBookmark()),
    shortcutOptions,
  );
  useShortcut(
    "readerFullscreen",
    readerShortcut(() => void toggleFullscreen()),
    shortcutOptions,
  );
  const zoomShortcut = (direction: 1 | -1) => (event: KeyboardEvent) => {
    if (!isTypingTarget(event) && !document.querySelector(openOverlay)) engine?.zoom?.(direction);
  };
  useShortcut("zoomIn", zoomShortcut(1), shortcutOptions);
  useShortcut("zoomOut", zoomShortcut(-1), shortcutOptions);
  useEffect(() => {
    if (doc?.format !== "pdf" || !engine || presenting) return;
    const onKey = (e: KeyboardEvent) => {
      if (
        isTypingTarget(e) ||
        !(e.ctrlKey || e.metaKey) ||
        e.altKey ||
        e.shiftKey ||
        (e.key !== "0" && e.key !== "1") ||
        document.querySelector(openOverlay)
      )
        return;
      e.preventDefault();
      const zoom: ZoomMode = e.key === "0" ? "fit-width" : 1;
      window.dispatchEvent(new CustomEvent("bookshelf:set-pdf-zoom", { detail: zoom }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc?.format, engine, presenting]);
  useShortcut(
    "readerFind",
    (e) => {
      if (doc?.format === "pdf") {
        if (!isTypingTarget(e)) engine?.find?.();
        return;
      }
      showLeft(true);
      setLeftTab("search");
      setTimeout(() => window.dispatchEvent(new Event("bookshelf:focus-find")), 50);
    },
    { allowInInputs: doc?.format !== "pdf", enabled: !presenting },
  );

  const addNoteForHighlight = async (highlightId: string) => {
    if (!doc) return;
    const h = useReader.getState().highlights.find((x) => x.id === highlightId);
    try {
      const n = await api.createNote({
        documentId: doc.id,
        highlightId,
        title: h ? h.text.slice(0, 60) : "",
        body: h ? `> ${h.text.replace(/\n+/g, " ")}\n\n` : "",
      });
      set({ activeHighlight: null });
      showRight(true);
      setRightTab("notes");
      setOpenNoteId(n.id);
    } catch (e) {
      toast.error("Could not create note", { description: errorMessage(e) });
    }
  };

  const back = () => {
    const canGoBack = isMobile() ? (window.history.state?.idx ?? 0) > 0 : window.history.length > 1;
    if (canGoBack) navigate(-1);
    else navigate("/library");
  };
  useBackHandler(true, back, BackPriority.reader);
  useBackHandler(immersive, () => setImmersive(false), BackPriority.immersive);
  useBackHandler(!!engine?.history?.back && !presenting, () => engine?.history?.back?.(), BackPriority.immersive + 0.5);
  useBackHandler(presenting, () => setPresenting(false), BackPriority.readerPanel);

  // The full-page states have no header, so on Windows they get a caption strip for the window buttons.
  if (error)
    return (
      <div className="flex h-full flex-col">
        <CaptionStrip />
        <div className="min-h-0 flex-1">
          <EngineError message={error} onRetry={retry} />
        </div>
      </div>
    );
  if (!doc || doc.id !== id || (!doc.remoteOnly && !doc.missing && !readerReady))
    return (
      <div className="flex h-full flex-col bg-bg">
        <CaptionStrip />
        <div className="min-h-0 flex-1">
          <EngineLoading />
        </div>
      </div>
    );
  if (doc.remoteOnly) {
    return <RemoteReaderState doc={doc} onBack={back} onRelinked={retry} />;
  }
  if (doc.missing) {
    return (
      <div className="flex h-full flex-col bg-bg">
        <CaptionStrip />
        <div className="grid min-h-0 flex-1 place-items-center">
          <EmptyState
            icon={Bookmark}
            title="File not found"
            description={
              <>
                BookShelf can't find <span className="font-medium">{doc.fileName}</span> at its saved location. Your highlights and notes
                are safe — locate the file to continue.
              </>
            }
            action={
              <div className="flex gap-2">
                <Button onClick={back}>Go back</Button>
                <Button
                  variant="primary"
                  onClick={async () => {
                    await relinkDocument(doc);
                    const d = await api.getDocument(doc.id);
                    if (!d.missing) navigate(0);
                  }}
                >
                  Locate file…
                </Button>
              </div>
            }
          />
        </div>
      </div>
    );
  }

  const Engine = {
    pdf: PdfEngine,
    epub: EpubEngine,
    txt: TextEngine,
    md: TextEngine,
    cbz: ComicEngine,
    docx: DocxEngine,
    pptx: PptxEngine,
  }[doc.format];
  const progress = location?.progress ?? doc.progress;
  const readingStyle = {
    "--reading-bg": palette.bg,
    "--reading-fg": palette.fg,
    // Full screen reveals the toolbar over the reader: PDF Find and the scrubber move below it.
    "--reader-chrome-top": `${fullscreen && !chromeHidden ? headerHeight : 0}px`,
    // Phones dock the selection bar above the bottom controls.
    "--reader-footer-h": `${footerHeight}px`,
  } as CSSProperties;
  const phoneChrome = "max-md:bg-(--reading-bg) max-md:text-(color:--reading-fg)";
  const selectMenuAction = (action: () => void) => {
    setMenu(null);
    action();
  };
  const openFind = () => {
    if (doc.format === "pdf") {
      engine?.find?.();
      return;
    }
    showLeft(true);
    setLeftTab("search");
  };
  const startPresentation = () => {
    closeReadAloud();
    setDesktopDisplay(false);
    setMenu(null);
    setPhonePanel(null);
    set({ selection: null, activeHighlight: null });
    engine?.clearSelection?.();
    setPresenting(true);
  };
  const showReadAloud = doc.format !== "cbz" && doc.format !== "pptx";
  const startReadAloud = () => {
    if (readAloudSource) readAloud.start(readAloudSource);
  };
  const restoreReadAloudFocus = () => {
    const trigger = document.getElementById(phone ? "reader-controls" : "reader-read-aloud");
    const headerVisible = !immersive && !presenting && !(fullscreen && chromeHidden);
    (headerVisible && trigger ? trigger : surface.current)?.focus({ preventScroll: true });
  };
  const footerHidden = fullscreen || immersive || presenting;
  const jumpToSyncedPosition = () => {
    if (!syncedPosition) return;
    const prev = useReader.getState().location;
    const target = syncedPosition;
    setLoadedReadingPosition(doc.id, target.locator);
    engine?.goTo(target.locator);
    clearSyncedPosition();
    if (prev && prev.locator !== target.locator) {
      const backPct = Math.round(prev.progress * 100);
      toast(`Continued from ${target.device}`, {
        duration: 8000,
        action: {
          label: `Back to ${backPct}%`,
          onClick: () => {
            setLoadedReadingPosition(doc.id, prev.locator);
            useReader.getState().engine?.goTo(prev.locator);
          },
        },
      });
    }
  };

  return (
    <div
      className={cn("flex h-full flex-col bg-bg", phoneChrome)}
      style={readingStyle}
      onMouseMove={(e) =>
        fullscreen && setChromeHidden(e.clientY > 70 && !(e.target instanceof Element && e.target.closest("header, [role='search']")))
      }
    >
      <header
        ref={headerRef}
        {...dragRegion(!fullscreen)}
        className={cn(
          "z-20 flex min-h-12 shrink-0 items-center gap-1 border-b border-border bg-bg px-2 pt-safe-t transition-[transform,translate,opacity] duration-(--motion-fast) ease-(--motion-ease) max-md:min-h-10 max-md:[&_button]:size-10 max-md:[&_button_svg]:size-4",
          phoneChrome,
          (immersive || presenting) && "hidden",
          fullscreen && "absolute inset-x-0 top-0 shadow-md",
          ownTitleBar() && !fullscreen && "pe-0",
          fullscreen && chromeHidden && "pointer-events-none -translate-y-full opacity-0",
          idleChromeHidden && "pointer-events-none opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100",
        )}
      >
        <IconButton label="Back" onClick={back}>
          <ArrowLeft className="rtl:-scale-x-100" />
        </IconButton>
        {doc.format === "pdf" && <PdfHistoryControls history={engine?.history} />}
        {!phone && (
          <IconButton
            data-tour="reader-contents"
            label="Contents & bookmarks"
            shortcut="Ctrl+["
            active={leftOpen}
            onClick={() => showLeft(!shownLeft)}
          >
            <PanelLeft className="rtl:-scale-x-100" />
          </IconButton>
        )}
        <div className="mx-2 min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold leading-tight">
            <bdi dir="auto">{doc.title}</bdi>
          </div>
          <div className="truncate text-[12px] text-muted max-md:text-[10px] max-md:text-(color:--reading-fg) max-md:opacity-70">
            <bdi dir="auto">{(phone ? [location?.label] : [doc.author, location?.label]).filter(Boolean).join(" · ")}</bdi>
          </div>
        </div>
        {!phone && (
          <>
            {syncedPosition && barDismissed && (
              <Button
                variant="ghost"
                size="sm"
                className="max-w-52 gap-1.5 text-[12px] text-accent"
                title={formatSyncedPositionLabel(syncedPosition)}
                aria-label={formatSyncedPositionLabel(syncedPosition)}
                onClick={jumpToSyncedPosition}
              >
                <RefreshCw className="size-3.5 shrink-0" />
                <span className="truncate">
                  {syncedPosition.movesBackwards ? "Back to" : "Go to"} {Math.round(syncedPosition.progress * 100)}%
                </span>
              </Button>
            )}
            {doc.format === "pdf" && <PdfZoomControls state={pdfZoom} />}
            <span className="hidden md:contents">
              <div className="mx-1 h-5 w-px bg-border" />
              <IconButton label="Previous" onClick={() => engine?.prev()}>
                <ChevronLeft className="rtl:-scale-x-100" />
              </IconButton>
              <IconButton label="Next" onClick={() => engine?.next()}>
                <ChevronRight className="rtl:-scale-x-100" />
              </IconButton>
              <IconButton label="Find in document" shortcut="Ctrl+F" onClick={openFind}>
                <Search />
              </IconButton>
            </span>
            {showReadAloud && (
              <IconButton
                id="reader-read-aloud"
                label="Read aloud"
                active={readAloudOpen}
                disabled={!readAloudSource}
                onClick={startReadAloud}
              >
                <Headphones />
              </IconButton>
            )}
            <ResponsivePopover
              open={desktopDisplay}
              onOpenChange={setDesktopDisplay}
              title="Display settings"
              trigger={
                <Button data-tour="reader-display" variant="ghost" size="icon" aria-label="Display settings">
                  <Type />
                </Button>
              }
              align="end"
              className="p-4"
            >
              {desktopDisplay && (
                <TypographyPopover
                  format={doc.format}
                  onPresent={startPresentation}
                  book={bookTypography}
                  defaults={defaults}
                  effective={typography}
                />
              )}
            </ResponsivePopover>
          </>
        )}
        {phone && doc.format === "pdf" && (
          <IconButton label="Find in PDF" onClick={openFind}>
            <Search />
          </IconButton>
        )}
        {assistantEnabled && (
          <button
            ref={askTrigger}
            type="button"
            aria-label="Ask assistant"
            aria-haspopup="dialog"
            aria-expanded={assistantOpen}
            onClick={() => setAssistantOpen(true)}
            className={cn(
              "inline-flex shrink-0 items-center justify-center rounded-full max-md:w-auto! max-md:min-w-10 text-[13px] font-semibold text-accent transition-colors focus-visible:outline-accent md:h-8",
              phone && doc.format === "pdf" && "ms-auto",
            )}
          >
            <span className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full bg-accent-soft px-2.5 ring-1 ring-inset ring-accent/25 hover:ring-accent/60">
              <Sparkles className="size-4" aria-hidden />
              <span className={cn(doc.format === "pdf" && "max-[360px]:hidden")}>Ask</span>
            </span>
          </button>
        )}
        <IconButton
          label={currentBookmark ? "Remove bookmark" : "Bookmark this page"}
          shortcut="Ctrl+D"
          onClick={toggleBookmark}
          active={!!currentBookmark}
        >
          <span aria-hidden="true" className="relative grid place-items-center">
            <Bookmark className={cn(currentBookmark && "opacity-0")} />
            <span ref={ribbon} className={cn("absolute inset-0 grid place-items-center text-accent", !currentBookmark && "opacity-0")}>
              <BookmarkCheck />
            </span>
          </span>
        </IconButton>
        {phone ? (
          <ResponsivePopover
            open={menu !== null}
            onOpenChange={(open) => setMenu(open ? "actions" : null)}
            title={menu === "display" ? "Display settings" : "Reader controls"}
            trigger={
              <Button id="reader-controls" data-tour="reader-controls" variant="ghost" size="icon" aria-label="Reader controls">
                <Ellipsis />
              </Button>
            }
          >
            {menu === "display" ? (
              <>
                <ReaderMenuRow icon={ArrowLeft} directional onClick={() => setMenu("actions")}>
                  Reader controls
                </ReaderMenuRow>
                <TypographyPopover
                  format={doc.format}
                  onPresent={startPresentation}
                  book={bookTypography}
                  defaults={defaults}
                  effective={typography}
                />
              </>
            ) : (
              <>
                <ReaderMenuRow
                  icon={PanelLeft}
                  directional
                  onClick={() =>
                    selectMenuAction(() => {
                      setLeftTab("contents");
                      showLeft(true);
                    })
                  }
                >
                  Contents & bookmarks
                </ReaderMenuRow>
                {syncedPosition && (
                  <ReaderMenuRow icon={RefreshCw} onClick={() => selectMenuAction(jumpToSyncedPosition)}>
                    {formatSyncedPositionLabel(syncedPosition)}
                  </ReaderMenuRow>
                )}
                <ReaderMenuRow icon={Search} onClick={() => selectMenuAction(openFind)}>
                  Find in document
                </ReaderMenuRow>
                <ReaderMenuRow icon={Search} onClick={() => selectMenuAction(() => setToolsOpen(true))}>
                  Translate & dictionary
                </ReaderMenuRow>
                {readAloudSource && (
                  <ReaderMenuRow icon={Headphones} onClick={() => selectMenuAction(startReadAloud)}>
                    Read aloud
                  </ReaderMenuRow>
                )}
                <ReaderMenuRow icon={Type} onClick={() => setMenu("display")}>
                  Display settings
                </ReaderMenuRow>
                {doc.format === "pdf" && (
                  <div className="flex min-h-12 flex-wrap items-center justify-between px-3">
                    <span className="text-sm font-medium">Zoom</span>
                    <PdfZoomControls state={pdfZoom} />
                  </div>
                )}
                <ReaderMenuRow icon={PanelRight} directional onClick={() => selectMenuAction(() => showRight(true))}>
                  Highlights, notes & info
                </ReaderMenuRow>
                <ReaderMenuRow icon={Maximize} onClick={() => selectMenuAction(toggleImmersive)}>
                  Full screen
                </ReaderMenuRow>
                <div className="grid grid-cols-2 border-t border-border">
                  <ReaderMenuRow icon={ChevronLeft} directional onClick={() => selectMenuAction(() => engine?.prev())}>
                    Previous
                  </ReaderMenuRow>
                  <ReaderMenuRow icon={ChevronRight} directional onClick={() => selectMenuAction(() => engine?.next())}>
                    Next
                  </ReaderMenuRow>
                </div>
              </>
            )}
          </ResponsivePopover>
        ) : (
          <>
            <span className="hidden md:contents">
              <IconButton label="Translate & dictionary" onClick={() => setToolsOpen(true)}>
                <Languages />
              </IconButton>
              <EyeComfortToggle />
              <ThemeToggle />
              <IconButton label={fullscreen ? "Exit full screen" : "Full screen"} shortcut="F11" onClick={toggleFullscreen}>
                {fullscreen ? <Minimize /> : <Maximize />}
              </IconButton>
            </span>
            <IconButton label="Highlights, notes & info" shortcut="Ctrl+]" active={rightOpen} onClick={() => showRight(!shownRight)}>
              <PanelRight className="rtl:-scale-x-100" />
            </IconButton>
          </>
        )}
        {!fullscreen && <WindowControls className="ms-1" />}
      </header>

      <div ref={panelWidths.rowRef} className="relative flex min-h-0 flex-1">
        <SidePanel side="left" open={leftPanelOpen} onClose={() => showLeft(false)} {...panelWidths.left}>
          <LeftPanel
            tab={leftTab}
            setTab={setLeftTab}
            onPickSearchResult={() => {
              if (phone) showLeft(false);
            }}
          />
        </SidePanel>
        <main data-reader-surface="" data-tour="reader-surface" tabIndex={-1} className="relative min-w-0 flex-1 focus:outline-none">
          <div className="absolute inset-0 overflow-clip">
            <div ref={surface} tabIndex={-1} className="relative h-full">
              <ReadingTypographyContext value={typography}>
                <ReaderRetry.Provider value={retry}>
                  <Suspense key={attempt} fallback={<EngineLoading />}>
                    {doc.format === "pdf" ? (
                      <PdfEngine
                        key={doc.id}
                        doc={doc}
                        initial={initial ?? null}
                        presenting={presenting}
                        findTarget={routeQuery ? { key: routeKey, query: routeQuery, locator: routeLocator ?? undefined } : undefined}
                      />
                    ) : (
                      <Engine key={doc.id} doc={doc} initial={initial ?? null} />
                    )}
                  </Suspense>
                </ReaderRetry.Provider>
              </ReadingTypographyContext>
            </div>
          </div>
          {!immersive && !presenting && <PageScrubber key={doc.id} surface={surface} />}
          <p role="status" className="sr-only">
            {finished && !presenting && `Finished ${doc.title}`}
          </p>
        </main>
        <SidePanel side="right" open={rightPanelOpen} onClose={() => showRight(false)} {...panelWidths.right}>
          <RightPanel tab={rightTab} setTab={setRightTab} openNoteId={openNoteId} setOpenNoteId={setOpenNoteId} />
        </SidePanel>
      </div>

      <div ref={footerRef} data-reader-footer="" className="relative shrink-0">
        {syncedPosition && !barDismissed && !presenting && (
          <PositionSyncBar
            notice={syncedPosition}
            atScreenEdge={footerHidden && !readAloudOpen && !finished}
            onGo={jumpToSyncedPosition}
            onClose={dismissBar}
          />
        )}
        {finished && !presenting && (
          <FinishedCard
            doc={doc}
            atScreenEdge={footerHidden && !readAloudOpen}
            onClose={() => {
              set({ finished: false });
              surface.current?.focus({ preventScroll: true });
            }}
            // Back then leads to where the finished book was opened, not into it again.
            onStart={(next) => navigate(`/read/${next}`, { replace: true })}
          />
        )}
        {readAloudOpen && (
          <ReadAloudBar
            player={readAloud}
            phone={phone}
            className={cn(phoneChrome, footerHidden && "pb-[max(0.25rem,env(safe-area-inset-bottom,0px))]")}
            returnFocus={restoreReadAloudFocus}
          />
        )}
        <footer
          className={cn(
            "flex min-h-7 items-center gap-3 border-t border-border bg-bg px-4 pb-safe-b text-[11px] tabular-nums text-subtle transition-opacity duration-(--motion-fast) ease-(--motion-ease)",
            phoneChrome,
            footerHidden && "hidden",
            idleChromeHidden && "pointer-events-none opacity-0",
          )}
        >
          {doc.format === "pdf" && engine && location?.page && location.total ? (
            <PdfPageBox page={location.page} total={location.total} jump={(page) => engine.goTo(String(page))} />
          ) : (
            <span>
              {location?.page && location.total && doc.format !== "epub" ? (
                <bdi dir="ltr">
                  {location.page} / {location.total}
                </bdi>
              ) : (
                <bdi dir="auto">{location?.label}</bdi>
              )}
            </span>
          )}
          <div className="relative h-1 flex-1 overflow-hidden rounded-full bg-border/70">
            <div className="h-full origin-left bg-accent rtl:origin-right" style={{ transform: `scaleX(${progress})` }} />
            <ChapterProgressTicks surface={surface} />
          </div>
          <Tooltip content="Overall progress" side="top">
            <span>{Math.round(progress * 100)}%</span>
          </Tooltip>
        </footer>
      </div>

      {assistantEnabled && (
        <Dialog open={assistantOpen} onOpenChange={setAssistantOpen}>
          <DialogContent
            wide
            title="Reading assistant"
            className="h-[min(44rem,82dvh)]"
            bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden px-4 pt-1 pb-1"
            onOpenAutoFocus={(event) => {
              const input = (event.currentTarget as HTMLElement).querySelector("textarea");
              if (input) {
                event.preventDefault();
                input.focus({ preventScroll: true });
              }
            }}
            onEscapeKeyDown={(event) => {
              if (document.querySelector('[role="listbox"][aria-label="Assistant commands"]')) event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (immersive || (fullscreen && chromeHidden) ? surface.current : askTrigger.current)?.focus({ preventScroll: true });
            }}
          >
            <AssistantView mode="reader" onJump={() => setAssistantOpen(false)} />
          </DialogContent>
        </Dialog>
      )}
      <Dialog open={toolsOpen} onOpenChange={setToolsOpen}>
        <DialogContent
          title="Translate & dictionary"
          description="Enter text or select it in the book. Download a language pack here on first use or in Settings > Library."
        >
          <Textarea aria-label="Text to look up" value={lookupText} onChange={(e) => setLookupText(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!lookupText.trim()}
              onClick={() => {
                setToolsOpen(false);
                openTranslate({
                  text: lookupText.trim(),
                  rect: { x: innerWidth / 2, y: 80, w: 1, h: 1 },
                  docId: doc.id,
                  language: doc.language,
                });
              }}
            >
              Translate
            </Button>
            <Button
              disabled={!lookupText.trim() || /\s/.test(lookupText.trim())}
              onClick={() => {
                setToolsOpen(false);
                useDefine.getState().open({ word: lookupText.trim(), rect: { x: innerWidth / 2, y: 80, w: 1, h: 1 } });
              }}
            >
              Define one word
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {!presenting && <TranslateCard />}
      {!presenting && (
        <InspectCard
          onAskInPanel={(prompt) => {
            useAssistant.getState().queueReaderPrompt(doc.id, prompt);
            setAssistantOpen(true);
          }}
        />
      )}
      {!presenting && (
        <SelectionPopover onReadAloud={readAloudSource ? (selection) => readAloud.start(readAloudSource, selection) : undefined} />
      )}
      {!presenting && <DefineHost />}
      {!presenting && <HighlightPopover onAddNote={addNoteForHighlight} />}
      {!presenting && <HighlightMotion surface={surface} />}
    </div>
  );
}
