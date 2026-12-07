import { useEffect, useLayoutEffect, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import * as Dialog from "@radix-ui/react-dialog";
import { Upload } from "lucide-react";
import { overlayMotion } from "@/components/ui/motion";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import { AddBooksButton, BottomNav } from "./BottomNav";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { SearchPalette } from "@/components/search/SearchPalette";
import { useBookReturn } from "@/components/library/DocumentCover";
import { useShortcut } from "@/hooks";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { useUI } from "@/stores/ui";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { importPaths, pickAndImportFiles, SUPPORTED_FORMATS_TEXT } from "@/features/documents/importer";
import { isMobile, isTauri } from "@/services/api";
import { cn } from "@/utils";

/** Window-level drag & drop. Tauri gives us real filesystem paths. */
function useFileDrop() {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!isTauri() || isMobile()) return;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === "enter" || p.type === "over") setDragging(true);
        else if (p.type === "leave") setDragging(false);
        else if (p.type === "drop") {
          setDragging(false);
          if (p.paths.length) void importPaths(p.paths);
        }
      })
      .then((u) => (unlisten = u));
    return () => unlisten?.();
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
  const firstRun = useLibrary((s) => s.loaded && !s.loadFailed && s.documents.length === 0);
  const fab = phone && (location.pathname === "/library" || (location.pathname === "/" && !firstRun));
  const navOpen = useUI((s) => s.mobileNavOpen);
  const setNavOpen = useUI((s) => s.setMobileNavOpen);
  useBackHandler(phone && navOpen, () => setNavOpen(false), BackPriority.drawer);
  useLayoutEffect(() => {
    const scroll = document.getElementById("main-scroll");
    if (scroll && returnedBook) scroll.scrollTop = returnedBook.scrollTop;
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
      {/* Desktop and tablets: the usual sidebar. Phones: bottom tabs plus a slide-in drawer. */}
      <div className="hidden h-full md:flex">
        <Sidebar />
      </div>
      {/* Modal so focus stays inside and returns to "More"; Radix keeps it mounted for the exit animation. */}
      <Dialog.Root open={phone && navOpen} onOpenChange={setNavOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className={cn("fixed inset-0 z-50 bg-black/40 md:hidden", overlayMotion)} />
          <Dialog.Content
            data-back-managed=""
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-50 shadow-lg focus:outline-none data-[state=closed]:pointer-events-none data-[state=open]:animate-[slide-in-left_var(--motion-normal)_var(--motion-ease)] data-[state=closed]:animate-[slide-out-left_var(--motion-fast)_var(--motion-ease)_forwards] md:hidden"
          >
            <Dialog.Title className="sr-only">Menu</Dialog.Title>
            <Sidebar drawer />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        {/* Phone Home/Library: the floating Add books button sits over the end of the list, so reserve its height. */}
        <main className={cn("min-h-0 flex-1 overflow-y-auto", fab && "max-md:pb-16")} id="main-scroll">
          <Outlet />
        </main>
        <BottomNav />
        {fab && (
          <AddBooksButton key={location.pathname} />
        )}
      </div>
      <SearchPalette />
      <GlobalShortcuts />
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-[70] grid place-items-center bg-bg/70 backdrop-blur-sm animate-fade-in">
          <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-accent/60 bg-surface px-16 py-12 shadow-lg">
            <div className="grid size-12 place-items-center rounded-xl bg-accent-soft text-accent">
              <Upload className="size-5" />
            </div>
            <p className="font-serif text-lg font-medium">Drop to add to your library</p>
            <p className="text-[13px] text-muted">{SUPPORTED_FORMATS_TEXT} Drop files or whole folders.</p>
          </div>
        </div>
      )}
    </div>
  );
}
