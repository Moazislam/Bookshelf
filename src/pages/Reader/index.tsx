import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  ChevronLeft,
  ChevronRight,
  Maximize,
  Minimize,
  PanelLeft,
  PanelRight,
  Search,
  Type,
  ZoomIn,
  ZoomOut,
  Columns2,
  Ellipsis,
  Rows3,
  Moon,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage, isMobile, isTauri } from "@/services/api";
import { listenAndroidVolumeKeys, setAndroidImmersive, setAndroidKeepScreenOn, setAndroidVolumeKeys } from "@/services/androidSystem";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { useReader } from "@/features/reading/store";
import { useReadingSession } from "@/features/reading/session";
import { useSwipePaging } from "@/features/reading/useSwipePaging";
import { LeftPanel, RightPanel, SidePanel, type LeftTab, type RightTab } from "@/features/reading/ReaderPanels";
import { HighlightPopover, SelectionPopover } from "@/features/reading/AnnotationPopovers";
import { PageScrubber } from "@/features/reading/PageScrubber";
import { PdfEngine, type ZoomMode } from "@/features/reading/engines/PdfEngine";
import { PdfDisplayControls, PdfHistoryControls, PdfPageBox } from "@/features/reading/engines/pdf/PdfReaderControls";
import { EpubEngine } from "@/features/reading/engines/EpubEngine";
import { TextEngine } from "@/features/reading/engines/TextEngine";
import { ComicEngine } from "@/features/reading/engines/ComicEngine";
import { EngineError, EngineLoading, readingPalette } from "@/features/reading/engines/common";
import { Button, EmptyState, IconButton, ResponsivePopover, SegmentedControl, Slider, Select, Switch, Tooltip } from "@/components/ui";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { ThemeToggle } from "@/components/layout/TopBar";
import { EyeComfortToggle } from "@/components/layout/EyeComfort";
import { relinkDocument } from "@/features/documents/actions";
import { useShortcut } from "@/hooks";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { cn, debounce, isTypingTarget } from "@/utils";
import type { Document } from "@/types";

const DocxEngine = lazy(() => import("@/features/reading/engines/DocxEngine").then((m) => ({ default: m.DocxEngine })));
const PptxEngine = lazy(() => import("@/features/reading/engines/PptxEngine"));

function TypographyPopover({ format, onPresent }: { format: Document["format"]; onPresent: () => void }) {
  const v = useSettings((s) => s.values);
  const set = useSettings((s) => s.set);
  const engine = useReader((s) => s.engine);
  if (format === "pdf") {
    return (
      <div className="w-full space-y-4 text-[13px] md:w-64">
        <div>
          <div className="mb-2 text-[12px] font-medium text-subtle">Layout</div>
          <SegmentedControl
            value={v["reading.pdfLayout"]}
            onChange={(x) => set("reading.pdfLayout", x)}
            options={[
              { value: "continuous", label: <><Rows3 /> Continuous</> },
              { value: "single", label: <><Columns2 /> Single page</> },
            ]}
          />
        </div>
        <PdfDisplayControls engine={engine} onPresent={onPresent} canPrint={!isMobile()} />
        <label className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2"><Moon className="size-3.5 text-muted" /> Dark pages in dark mode</span>
          <Switch checked={v["reading.pdfDarkInvert"]} onChange={(x) => set("reading.pdfDarkInvert", x)} label="Dark pages in dark mode" />
        </label>
        {v["reading.pdfDarkInvert"] && (
          <label className="flex items-center justify-between gap-3">
            <span>Dark page style</span>
            <Select
              className="h-8 w-28"
              value={v["reading.pdfDarkMode"]}
              onChange={(e) => set("reading.pdfDarkMode", e.target.value === "smart" ? "smart" : "invert")}
            >
              <option value="invert">Invert</option>
              <option value="smart">Smart</option>
            </Select>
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
          <SegmentedControl value={v["reading.comicFit"]} onChange={(x) => set("reading.comicFit", x)} options={[{ value: "height", label: "Height" }, { value: "width", label: "Width" }, { value: "both", label: "Page" }]} />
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
      <div>
        <div className="mb-2 text-[12px] font-medium text-subtle">Theme</div>
        <div className="grid grid-cols-4 gap-2">
          {(
            [
              ["auto", "Auto", "linear-gradient(135deg,#fffdf9 50%,#18181b 50%)", "#555"],
              ["light", "Light", "#fffdf9", "#24211d"],
              ["sepia", "Sepia", "#f4ecd8", "#4a3b28"],
              ["dark", "Dark", "#18181b", "#dedbd4"],
            ] as const
          ).map(([k, label, bg, fg]) => (
            <button key={k} onClick={() => set("reading.theme", k)} className={cn("flex h-12 flex-col items-center justify-center rounded-md border text-[11px] font-medium", v["reading.theme"] === k ? "border-accent ring-2 ring-accent/30" : "border-border")} style={{ background: bg, color: fg }}>
              <span className="font-serif text-[15px]">Aa</span>
              {label}
            </button>
          ))}
        </div>
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-[12px] font-medium text-subtle">Font</span>
        <Select value={v["reading.font"]} onChange={(e) => set("reading.font", e.target.value as typeof v["reading.font"])} className="h-11 md:h-8">
          <option value="literata">Literata</option>
          <option value="serif">Source Serif</option>
          <option value="sans">Inter (sans-serif)</option>
          {format === "epub" && <option value="publisher">Publisher default</option>}
        </Select>
      </label>
      <div>
        <div className="mb-1.5 flex justify-between text-[12px] font-medium text-subtle"><span>Size</span><span className="tabular-nums">{v["reading.fontSize"]}%</span></div>
        <Slider value={v["reading.fontSize"]} min={70} max={200} step={5} onChange={(x) => set("reading.fontSize", x)} label="Font size" />
      </div>
      <div>
        <div className="mb-1.5 flex justify-between text-[12px] font-medium text-subtle"><span>Line spacing</span><span className="tabular-nums">{v["reading.lineHeight"].toFixed(2)}</span></div>
        <Slider value={v["reading.lineHeight"]} min={1.2} max={2.4} step={0.05} onChange={(x) => set("reading.lineHeight", x)} label="Line spacing" />
      </div>
      <div>
        <div className="mb-1.5 flex justify-between text-[12px] font-medium text-subtle"><span>Margins</span></div>
        <Slider value={v["reading.margins"]} min={0} max={4} step={1} onChange={(x) => set("reading.margins", x)} label="Margins" />
      </div>
      <div className="flex items-center justify-between gap-3 max-md:flex-wrap">
        <SegmentedControl size="sm" value={v["reading.align"]} onChange={(x) => set("reading.align", x)} options={[{ value: "left", label: "Left" }, { value: "justify", label: "Justify" }]} />
        {format === "epub" && (
          <SegmentedControl size="sm" value={v["reading.epubFlow"]} onChange={(x) => set("reading.epubFlow", x)} options={[{ value: "paginated", label: "Pages" }, { value: "scrolled", label: "Scroll" }]} />
        )}
      </div>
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
      <IconButton label="Zoom out" shortcut="Ctrl+-" onClick={() => engine?.zoom?.(-1)}><ZoomOut /></IconButton>
      <Select
        value={custom ? "custom" : state.zoom}
        onChange={(e) => {
          const v = e.target.value;
          setZoom(v === "fit-width" || v === "fit-page" ? v : Number(v));
        }}
        className="h-11 w-[104px] px-2 text-[12px] md:h-7"
        aria-label="Zoom"
      >
        <option value="fit-width">Fit width</option>
        <option value="fit-page">Fit page</option>
        {custom && <option value="custom">{state.percent}%</option>}
        {presets.map((z) => <option key={z} value={z}>{z * 100}%</option>)}
      </Select>
      <IconButton label="Zoom in" shortcut="Ctrl+=" onClick={() => engine?.zoom?.(1)}><ZoomIn /></IconButton>
    </div>
  );
}

function ReaderMenuRow({ icon: Icon, children, onClick }: { icon: typeof PanelLeft; children: string; onClick: () => void }) {
  return <Button variant="ghost" className="h-12 w-full justify-start gap-3 px-3 text-sm text-fg" onClick={onClick}><Icon />{children}</Button>;
}

function savePosition(docId: string, locator: string, progress: number) {
  const saved = api.saveReadingPosition(docId, locator, progress).catch(() => {});
  const cur = useLibrary.getState().byId[docId];
  if (cur) useLibrary.getState().upsertDocuments([{ ...cur, progress, openedAt: Date.now() }]);
  return saved;
}

export function ReaderPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const fromStore = useLibrary((s) => (id ? s.byId[id] : undefined));
  const loaded = useLibrary((s) => s.loaded);
  const reset = useReader((s) => s.reset);
  const set = useReader((s) => s.set);
  const engine = useReader((s) => s.engine);
  const location = useReader((s) => s.location);
  const bookmarks = useReader((s) => s.bookmarks);
  const readingTheme = useSettings((s) => s.values["reading.theme"]);
  const epubFlow = useSettings((s) => s.values["reading.epubFlow"]);
  const pdfLayout = useSettings((s) => s.values["reading.pdfLayout"]);
  const pptxLayout = useSettings((s) => s.values["reading.pptxLayout"]);
  const keepScreenOn = useSettings((s) => s.values["reading.keepScreenOn"]);
  const volumeKeys = useSettings((s) => s.values["reading.volumeKeys"]);
  const phone = usePhoneLayout();
  const touchReader = phone || isMobile();
  const surface = useRef<HTMLElement>(null);

  const [doc, setDoc] = useState<Document | null>(null);
  const [initial, setInitial] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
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

  const shownLeft = phone ? phonePanel === "left" : leftOpen;
  const shownRight = phone ? phonePanel === "right" : rightOpen;
  const showLeft = (open: boolean) => phone ? setPhonePanel(open ? "left" : null) : setLeftOpen(open);
  const showRight = (open: boolean) => phone ? setPhonePanel(open ? "right" : null) : setRightOpen(open);

  const readerReady = Boolean(doc && doc.id === id && !doc.missing && !error && initial !== undefined);
  const volumePagingEnabled = readerReady && Boolean(engine) && volumeKeys && isMobile();
  const toggleImmersive = useCallback(() => {
    setPhonePanel(null);
    setImmersive((on) => !on);
  }, []);
  const paginated = (doc?.format === "epub" && epubFlow === "paginated") || doc?.format === "cbz" ||
    (doc?.format === "pptx" && pptxLayout === "single") || (doc?.format === "pdf" && pdfLayout === "single");
  useSwipePaging(surface, {
    active: (touchReader || presenting) && readerReady && (!phone || !phonePanel) && !menu,
    paginated: paginated || presenting,
    epub: doc?.format === "epub",
    pdf: doc?.format === "pdf",
    onCenterTap: presenting ? () => {} : toggleImmersive,
  });

  useEffect(() => {
    if (!immersive && !presenting) return;
    void setAndroidImmersive(true);
    return () => { void setAndroidImmersive(false); };
  }, [immersive, presenting]);

  useEffect(() => {
    if (!readerReady || !keepScreenOn) return;
    void setAndroidKeepScreenOn(true);
    return () => { void setAndroidKeepScreenOn(false); };
  }, [readerReady, keepScreenOn]);

  useEffect(() => {
    if (!volumePagingEnabled) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void listenAndroidVolumeKeys((direction) => useReader.getState().engine?.[direction]())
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

  // Load document, annotations and the starting location.
  useEffect(() => {
    if (!id || !loaded) return;
    let alive = true;
    setInitial(undefined);
    setError(null);
    setImmersive(false);
    setPhonePanel(null);
    setMenu(null);
    setDesktopDisplay(false);
    setPresenting(false);
    (async () => {
      const d = fromStore ?? (await api.getDocument(id));
      if (!alive) return;
      if (d.missing) {
        setDoc(d);
        return;
      }
      reset(d);
      setDoc(d);
      const [highlights, bm, pos] = await Promise.all([api.listHighlights(d.id), api.listBookmarks(d.id), api.getReadingPosition(d.id)]);
      if (!alive) return;
      set({ highlights, bookmarks: bm });
      const hlId = params.get("hl");
      const hl = hlId ? highlights.find((h) => h.id === hlId) : undefined;
      const q = params.get("q");
      if (q) {
        set({ findQuery: q });
        setLeftTab("search");
        setPhonePanel("left");
      }
      setInitial(params.get("loc") ?? (hl ? hl.locator : null) ?? pos?.locator ?? null);
      if (hl) setTimeout(() => { if (alive) useReader.getState().engine?.goToHighlight(hl); }, 900);
      await api.markDocumentOpened(d.id);
      const fresh = await api.getDocument(d.id);
      useLibrary.getState().upsertDocuments([fresh]);
    })().catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, loaded]);

  useReadingSession(doc && doc.id === id && !doc.missing ? doc.id : undefined);

  // Persist position (debounced) and keep progress in the library store fresh.
  const save = useRef(debounce(savePosition, 800));
  useEffect(() => {
    if (readerReady && doc && location) save.current(doc.id, location.locator, location.progress);
  }, [doc, location, readerReady]);
  useEffect(() => {
    const flushOnExit = () => {
      save.current.cancel();
      const { doc: current, location: loc } = useReader.getState();
      if (current && current.id === id && loc) return savePosition(current.id, loc.locator, loc.progress);
    };
    window.addEventListener("beforeunload", flushOnExit);
    return () => {
      window.removeEventListener("beforeunload", flushOnExit);
      const saved = flushOnExit();
      reset(null);
      void Promise.resolve(saved).then(() => useLibrary.getState().refreshDocuments()).catch(() => {});
    };
  }, [id, reset]);

  const currentBookmark = bookmarks.find((b) => {
    const t = engine?.bookmarkTarget();
    return t && b.locator === t.locator;
  });

  const toggleBookmark = useCallback(async () => {
    if (!doc || !engine) return;
    const t = engine.bookmarkTarget();
    if (!t) return;
    const existing = useReader.getState().bookmarks.find((b) => b.locator === t.locator);
    try {
      if (existing) {
        await api.deleteBookmark(existing.id);
        set({ bookmarks: useReader.getState().bookmarks.filter((b) => b.id !== existing.id) });
        toast("Bookmark removed");
      } else {
        const b = await api.createBookmark({ documentId: doc.id, locator: t.locator, label: t.label, sortKey: t.sortKey });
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
    if (isTauri()) await getCurrentWindow().setFullscreen(next).catch(() => {});
    else if (next) document.documentElement.requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }, [fullscreen, touchReader, toggleImmersive]);

  useEffect(() => {
    if (!presenting || fullscreen || isMobile()) return;
    const root = document.documentElement;
    if (isTauri()) {
      const win = getCurrentWindow();
      const enter = win.setFullscreen(true).catch((e) => console.warn("Could not enter PDF presentation full screen", e));
      return () => { void enter.then(() => win.setFullscreen(false)).catch((e) => console.warn("Could not leave PDF presentation full screen", e)); };
    }
    if (!root.requestFullscreen || document.fullscreenElement) return;
    const enter = root.requestFullscreen().catch((e) => console.warn("Could not enter PDF presentation full screen", e));
    const onChange = () => { if (!document.fullscreenElement) setPresenting(false); };
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      void enter.then(() => { if (document.fullscreenElement === root) return document.exitFullscreen(); })
        .catch((e) => console.warn("Could not leave PDF presentation full screen", e));
    };
  }, [presenting, fullscreen]);

  // Keyboard navigation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingTarget(e)) return;
      const eng = useReader.getState().engine;
      if (!eng) return;
      if (doc?.format === "pdf" && !isMobile() && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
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
      if (["ArrowRight", "PageDown"].includes(e.key) || (e.key === " " && !e.shiftKey && (doc?.format === "epub" || doc?.format === "cbz" || doc?.format === "pptx"))) {
        if (doc?.format === "pdf" && e.key === "ArrowRight" && useSettings.getState().values["reading.pdfLayout"] === "continuous") return;
        e.preventDefault();
        eng.next();
      } else if (["ArrowLeft", "PageUp"].includes(e.key)) {
        if (doc?.format === "pdf" && e.key === "ArrowLeft" && useSettings.getState().values["reading.pdfLayout"] === "continuous") return;
        e.preventDefault();
        eng.prev();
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
  useShortcut("readerLeftPanel", readerShortcut(() => showLeft(!shownLeft)), shortcutOptions);
  useShortcut("readerRightPanel", readerShortcut(() => showRight(!shownRight)), shortcutOptions);
  useShortcut("readerBookmark", readerShortcut(() => void toggleBookmark()), shortcutOptions);
  useShortcut("readerFullscreen", readerShortcut(() => void toggleFullscreen()), shortcutOptions);
  useShortcut("zoomIn", readerShortcut(() => engine?.zoom?.(1)), shortcutOptions);
  useShortcut("zoomOut", readerShortcut(() => engine?.zoom?.(-1)), shortcutOptions);
  useEffect(() => {
    if (doc?.format !== "pdf" || !engine || presenting) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e) || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || (e.key !== "0" && e.key !== "1")) return;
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
      const n = await api.createNote({ documentId: doc.id, highlightId, title: h ? h.text.slice(0, 60) : "", body: h ? `> ${h.text.replace(/\n+/g, " ")}\n\n` : "" });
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

  if (error) return <div className="h-full"><EngineError message={error} /></div>;
  if (!doc || doc.id !== id || (initial === undefined && !doc.missing)) return <div className="h-full bg-bg"><EngineLoading /></div>;
  if (doc.missing) {
    return (
      <div className="grid h-full place-items-center bg-bg">
        <EmptyState
          icon={Bookmark}
          title="File not found"
          description={<>BookShelf can't find <span className="font-medium">{doc.fileName}</span> at its saved location. Your highlights and notes are safe — locate the file to continue.</>}
          action={
            <div className="flex gap-2">
              <Button onClick={back}>Go back</Button>
              <Button variant="primary" onClick={async () => { await relinkDocument(doc); const d = await api.getDocument(doc.id); if (!d.missing) navigate(0); }}>Locate file…</Button>
            </div>
          }
        />
      </div>
    );
  }

  const Engine = { pdf: PdfEngine, epub: EpubEngine, txt: TextEngine, md: TextEngine, cbz: ComicEngine, docx: DocxEngine, pptx: PptxEngine }[doc.format];
  const progress = location?.progress ?? doc.progress;
  const palette = phone && readingTheme !== "auto" ? readingPalette(readingTheme) : undefined;
  const readingStyle = palette ? { "--reading-bg": palette.bg, "--reading-fg": palette.fg } as CSSProperties : undefined;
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
    setDesktopDisplay(false);
    setMenu(null);
    setPhonePanel(null);
    set({ selection: null, activeHighlight: null });
    engine?.clearSelection?.();
    setPresenting(true);
  };

  return (
    <div className={cn("flex h-full flex-col bg-bg", phoneChrome)} style={readingStyle} onMouseMove={(e) => fullscreen && setChromeHidden(e.clientY > 70)}>
      <header className={cn("z-20 flex min-h-12 shrink-0 items-center gap-1 border-b border-border bg-bg px-2 pt-safe-t transition-[transform,opacity] max-md:motion-reduce:transition-none", phoneChrome, (immersive || presenting) && "hidden", fullscreen && "absolute inset-x-0 top-0 shadow-md", fullscreen && chromeHidden && "pointer-events-none -translate-y-full opacity-0")}>
        <IconButton label="Back" onClick={back}><ArrowLeft /></IconButton>
        {doc.format === "pdf" && <PdfHistoryControls history={engine?.history} />}
        {!phone && <IconButton data-tour="reader-contents" label="Contents & bookmarks" shortcut="Ctrl+[" active={leftOpen} onClick={() => showLeft(!shownLeft)}><PanelLeft /></IconButton>}
        <div className="mx-2 min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold leading-tight">{doc.title}</div>
          <div className="truncate text-[12px] text-muted max-md:text-(color:--reading-fg) max-md:opacity-70">{[doc.author, location?.label].filter(Boolean).join(" · ")}</div>
        </div>
        {!phone && (
          <>
            {doc.format === "pdf" && <PdfZoomControls state={pdfZoom} />}
            <span className="hidden md:contents">
              <div className="mx-1 h-5 w-px bg-border" />
              <IconButton label="Previous" onClick={() => engine?.prev()}><ChevronLeft /></IconButton>
              <IconButton label="Next" onClick={() => engine?.next()}><ChevronRight /></IconButton>
              <IconButton label="Find in document" shortcut="Ctrl+F" onClick={openFind}><Search /></IconButton>
            </span>
            <ResponsivePopover open={desktopDisplay} onOpenChange={setDesktopDisplay} title="Display settings" trigger={<Button data-tour="reader-display" variant="ghost" size="icon" aria-label="Display settings"><Type /></Button>} align="end" className="p-4">
              <TypographyPopover format={doc.format} onPresent={startPresentation} />
            </ResponsivePopover>
          </>
        )}
        {phone && doc.format === "pdf" && <IconButton label="Find in PDF" onClick={openFind}><Search /></IconButton>}
        <IconButton label={currentBookmark ? "Remove bookmark" : "Bookmark this page"} shortcut="Ctrl+D" onClick={toggleBookmark} active={!!currentBookmark}>
          {currentBookmark ? <BookmarkCheck className="text-accent" /> : <Bookmark />}
        </IconButton>
        {phone ? (
          <ResponsivePopover
            open={menu !== null}
            onOpenChange={(open) => setMenu(open ? "actions" : null)}
            title={menu === "display" ? "Display settings" : "Reader controls"}
            trigger={<Button data-tour="reader-controls" variant="ghost" size="icon" aria-label="Reader controls"><Ellipsis /></Button>}
          >
            {menu === "display" ? (
              <>
                <ReaderMenuRow icon={ArrowLeft} onClick={() => setMenu("actions")}>Reader controls</ReaderMenuRow>
                <TypographyPopover format={doc.format} onPresent={startPresentation} />
              </>
            ) : (
              <>
                <ReaderMenuRow icon={PanelLeft} onClick={() => selectMenuAction(() => { setLeftTab("contents"); showLeft(true); })}>Contents & bookmarks</ReaderMenuRow>
                <ReaderMenuRow icon={Search} onClick={() => selectMenuAction(openFind)}>Find in document</ReaderMenuRow>
                <ReaderMenuRow icon={Type} onClick={() => setMenu("display")}>Display settings</ReaderMenuRow>
                {doc.format === "pdf" && <div className="flex min-h-12 flex-wrap items-center justify-between px-3"><span className="text-sm font-medium">Zoom</span><PdfZoomControls state={pdfZoom} /></div>}
                <ReaderMenuRow icon={PanelRight} onClick={() => selectMenuAction(() => showRight(true))}>Highlights, notes & info</ReaderMenuRow>
                <ReaderMenuRow icon={Maximize} onClick={() => selectMenuAction(toggleImmersive)}>Full screen</ReaderMenuRow>
                <div className="grid grid-cols-2 border-t border-border">
                  <ReaderMenuRow icon={ChevronLeft} onClick={() => selectMenuAction(() => engine?.prev())}>Previous</ReaderMenuRow>
                  <ReaderMenuRow icon={ChevronRight} onClick={() => selectMenuAction(() => engine?.next())}>Next</ReaderMenuRow>
                </div>
              </>
            )}
          </ResponsivePopover>
        ) : (
          <>
            <span className="hidden md:contents">
              <EyeComfortToggle />
              <ThemeToggle />
              <IconButton label={fullscreen ? "Exit full screen" : "Full screen"} shortcut="F11" onClick={toggleFullscreen}>{fullscreen ? <Minimize /> : <Maximize />}</IconButton>
            </span>
            <IconButton label="Highlights, notes & info" shortcut="Ctrl+]" active={rightOpen} onClick={() => showRight(!shownRight)}><PanelRight /></IconButton>
          </>
        )}
      </header>

      <div className="relative flex min-h-0 flex-1">
        <SidePanel side="left" open={shownLeft && !fullscreen && !immersive && !presenting} onClose={() => showLeft(false)} storageKey="bookshelf.reader.leftWidth">
          <LeftPanel tab={leftTab} setTab={setLeftTab} onPickSearchResult={() => { if (phone) showLeft(false); }} />
        </SidePanel>
        <main ref={surface} data-tour="reader-surface" className="relative min-w-0 flex-1">
          <Suspense fallback={<EngineLoading />}>
            {doc.format === "pdf" ? <PdfEngine key={doc.id} doc={doc} initial={initial ?? null} presenting={presenting} /> : <Engine key={doc.id} doc={doc} initial={initial ?? null} />}
          </Suspense>
          {!immersive && !presenting && <PageScrubber key={doc.id} />}
        </main>
        <SidePanel side="right" open={shownRight && !fullscreen && !immersive && !presenting} onClose={() => showRight(false)} storageKey="bookshelf.reader.rightWidth">
          <RightPanel tab={rightTab} setTab={setRightTab} openNoteId={openNoteId} setOpenNoteId={setOpenNoteId} />
        </SidePanel>
      </div>

      <footer className={cn("flex min-h-7 shrink-0 items-center gap-3 border-t border-border bg-bg px-4 pb-safe-b text-[11px] tabular-nums text-subtle", phoneChrome, (fullscreen || immersive || presenting) && "hidden")}>
        {doc.format === "pdf" && engine && location?.page && location.total ? (
          <PdfPageBox page={location.page} total={location.total} jump={(page) => engine.goTo(String(page))} />
        ) : <span>{location?.page && location.total && doc.format !== "epub" ? `${location.page} / ${location.total}` : location?.label}</span>}
        <div className="h-1 flex-1 overflow-hidden rounded-full bg-border/70">
          <div className="h-full bg-accent transition-[width] max-md:motion-reduce:transition-none" style={{ width: `${progress * 100}%` }} />
        </div>
        <Tooltip content="Overall progress" side="top"><span>{Math.round(progress * 100)}%</span></Tooltip>
      </footer>

      {!presenting && <SelectionPopover />}
      {!presenting && <HighlightPopover onAddNote={addNoteForHighlight} />}
    </div>
  );
}
