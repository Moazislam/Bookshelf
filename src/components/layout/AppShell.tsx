import { useEffect, useLayoutEffect, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import * as Dialog from "@radix-ui/react-dialog";
import { Upload } from "lucide-react";
import { overlayMotion } from "@/components/ui/motion";
import { overlayClass } from "@/components/ui/overlay";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import { FloatingAddBooks, showFloatingAdd } from "./FloatingAddBooks";
import { DownloadQueueBar } from "@/features/sync/DownloadQueueBar";
import { useLibrary } from "@/stores/library";
import { BottomNav } from "./BottomNav";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { SearchPalette } from "@/components/search/SearchPalette";
import { useBookReturn } from "@/components/library/DocumentCover";
import { useShortcut } from "@/hooks";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { useUI } from "@/stores/ui";
import { useSettings } from "@/stores/settings";
import { offerDesktopImport } from "@/features/documents/ImportTarget";
import { pickAndImportFiles, SUPPORTED_FORMATS_TEXT } from "@/features/documents/importer";
import { isMobile, isTauri } from "@/services/api";
import { cn } from "@/utils";

/** Window-level drag & drop. Tauri gives us real filesystem paths. */
function useFileDrop() {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!isTauri() || isMobile()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed) return;
        const p = event.payload;
        if (p.type === "enter" || p.type === "over") setDragging(true);
        else if (p.type === "leave") setDragging(false);
        else if (p.type === "drop") {
          setDragging(false);
          if (p.paths.length) offerDesktopImport(p.paths);
        }
      })
      .then((off) => {
        if (disposed) off();
        else unlisten = off;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  return dragging;
}

export function GlobalShortcuts() {
  const setSearchOpen = useUI((s) => s.setSearchOpen);
  const toggleSidebar = useUI((s) => s.toggleSidebar);
  const settings = useSettings();
  useShortcut("search", () => setSearchOpen(true), { allowInInputs: true });
  useShortcut("import", () => void pickAndImportFiles(), { allowInInputs: "never" });
  useShortcut("toggleSidebar", toggleSidebar);
  useShortcut("toggleTheme", () => {
    const dark = document.documentElement.classList.contains("dark");
    settings.set("appearance.theme", dark ? "light" : "dark");
  });
  return null;
}

export function AppShell() {
  const dragging = useFileDrop();
  const navigate = useNavigate();
  const location = useLocation();
  const returnedBook = useBookReturn();
  const phone = usePhoneLayout();
  const populated = useLibrary((s) => s.loaded && !s.loadFailed && s.documents.length > 0);
  const showAdd = showFloatingAdd(phone, location.pathname, populated);
  const navOpen = useUI((s) => s.mobileNavOpen);
  const setNavOpen = useUI((s) => s.setMobileNavOpen);
  useBackHandler(phone && navOpen, () => setNavOpen(false), BackPriority.drawer);
  useLayoutEffect(() => {
    const scroll = document.getElementById("main-scroll");
    if (!scroll || !returnedBook) return;
    scroll.scrollTop = returnedBook.scrollTop;
    if (!returnedBook.focusBookId) return;

    const selector = `[data-book-target="${CSS.escape(returnedBook.focusBookId)}"]`;
    const restoreFocus = () => {
      if (document.activeElement !== document.body) return true;
      const target = scroll.querySelector<HTMLElement>(selector);
      if (!target) return false;
      target.focus({ preventScroll: true });
      return true;
    };
    if (restoreFocus()) return;

    // The virtualizer may mount the returned book after the shell commits.
    const interactions = new AbortController();
    const observer = new MutationObserver(() => {
      if (restoreFocus()) stop();
    });
    const stop = () => {
      observer.disconnect();
      interactions.abort();
    };
    for (const event of ["keydown", "pointerdown", "wheel", "focusin"]) {
      document.addEventListener(event, stop, { capture: true, signal: interactions.signal });
    }
    observer.observe(scroll, { childList: true, subtree: true });
    return stop;
  }, [returnedBook]);
  useEffect(() => setNavOpen(false), [location.pathname, setNavOpen]);
  useEffect(() => {
    // Allow the reader's "back" to land somewhere sensible on first launch.
    const onNav = (e: Event) => navigate((e as CustomEvent<string>).detail);
    window.addEventListener("bookshelf:navigate", onNav);
    return () => window.removeEventListener("bookshelf:navigate", onNav);
  }, [navigate]);

  return (
    <div className={returnedBook && !returnedBook.native ? "reader-route-fade flex h-full" : "flex h-full"}>
      <button
        className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-surface focus:p-3"
        onClick={() =>
          (document.querySelector<HTMLElement>("#main-scroll [data-book-target]") ?? document.getElementById("main-scroll"))?.focus()
        }
      >
        Skip to books
      </button>
      {/* Desktop and tablets: the usual sidebar. Phones: bottom tabs plus a slide-in drawer. */}
      {!phone && <Sidebar />}
      {/* Modal so focus stays inside and returns to "More"; Radix keeps it mounted for the exit animation. */}
      <Dialog.Root open={phone && navOpen} onOpenChange={setNavOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className={cn(overlayClass, "md:hidden", overlayMotion)} />
          <Dialog.Content
            data-back-managed=""
            aria-describedby={undefined}
            className="fixed inset-y-0 start-0 z-50 shadow-lg focus:outline-none data-[state=closed]:pointer-events-none data-[state=open]:animate-slide-in-start data-[state=closed]:animate-slide-out-start md:hidden"
          >
            <Dialog.Title className="sr-only">Menu</Dialog.Title>
            <Sidebar drawer />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <div className="relative flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main
          className={cn(
            "min-h-0 flex-1 overflow-y-auto",
            // Pages scroll under the floating dock; the padding lets their end, and focused items, clear it.
            showAdd
              ? "pb-[calc(var(--dock-space)+88px)] scroll-pb-[calc(var(--dock-space)+88px)]"
              : "max-md:pb-(--dock-space) max-md:scroll-pb-(--dock-space)",
          )}
          id="main-scroll"
          tabIndex={-1}
        >
          <Outlet />
        </main>
        {showAdd && <FloatingAddBooks key={location.pathname} />}
        <DownloadQueueBar />
        <BottomNav />
      </div>
      <SearchPalette />
      <GlobalShortcuts />
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-[70] grid place-items-center bg-bg/70 backdrop-blur-sm animate-fade-in">
          <div className="flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-accent/60 bg-surface px-16 py-12 shadow-lg">
            <div className="grid size-12 place-items-center rounded-xl bg-accent-soft text-accent">
              <Upload className="size-5" />
            </div>
            <p className="font-serif text-[19px] font-medium">Drop to add to your library</p>
            <p className="text-[13px] text-muted">{SUPPORTED_FORMATS_TEXT} Drop files or whole folders.</p>
          </div>
        </div>
      )}
    </div>
  );
}
