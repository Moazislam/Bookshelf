import { useEffect, useSyncExternalStore } from "react";
import { createHashRouter, Navigate, RouterProvider } from "react-router-dom";
import { Toaster } from "sonner";
import { AppShell } from "@/components/layout/AppShell";
import { RouteError } from "@/components/layout/RouteError";
import { EyeComfortOverlay } from "@/components/layout/EyeComfort";
import { DocumentDialogs } from "@/components/library/DocumentDialogs";
import { TooltipProvider } from "@/components/ui";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { DashboardPage } from "@/pages/Dashboard";
import { FavoritesPage, LibraryPage, ReadingPage } from "@/pages/Library";
import { CollectionDetailPage, CollectionsPage } from "@/pages/Collections";
import { NotesPage } from "@/pages/Notes";
import { HistoryPage } from "@/pages/History";
import { StatisticsPage } from "@/pages/Statistics";
import { SettingsPage } from "@/pages/Settings";
import { ReaderPage } from "@/pages/Reader";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { initAndroidImportListeners, initImportListeners } from "@/features/documents/importer";
import { readingPalette } from "@/features/reading/engines/common";
import { listenAndroidBack } from "@/hooks/useBackHandler";
import { isAndroidApp, setAndroidSystemBars } from "@/services/androidSystem";
import { resumePendingPdfWork } from "@/services/pdfProcessing";
import { isOcrRunning, resumeInterruptedOcr } from "@/services/ocr";
import { startUpdateChecker } from "@/services/updates";
import { OcrDialog } from "@/features/ocr/OcrDialog";
import { Tour } from "@/features/tour/Tour";
import { api, isMobile, isTauri } from "@/services/api";

const router = createHashRouter([
  {
    path: "/",
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <DashboardPage /> },
      { path: "library", element: <LibraryPage /> },
      { path: "reading", element: <ReadingPage /> },
      { path: "favorites", element: <FavoritesPage /> },
      { path: "collections", element: <CollectionsPage /> },
      { path: "collections/:id", element: <CollectionDetailPage /> },
      { path: "notes", element: <NotesPage /> },
      { path: "history", element: <HistoryPage /> },
      { path: "stats", element: <StatisticsPage /> },
      { path: "settings", element: <SettingsPage /> },
    ],
  },
  { path: "/read/:id", element: <ReaderPage />, errorElement: <RouteError /> },
  { path: "*", element: <Navigate to="/" replace /> },
]);

const onHashChange = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};

/** On phones, keep toasts above the bottom tab bar (the reader has no tab bar). */
function useToastOffset() {
  const phone = usePhoneLayout();
  const reading = useSyncExternalStore(onHashChange, () => window.location.hash.startsWith("#/read/"), () => false);
  if (!phone || reading) return undefined;
  return { bottom: "calc(4.75rem + env(safe-area-inset-bottom, 0px))" };
}

export default function App() {
  const toastOffset = useToastOffset();
  useEffect(() => {
    if (!isTauri()) return;
    (async () => {
      await useSettings.getState().load();
      startUpdateChecker();
      await useLibrary.getState().loadAll();
      await initImportListeners();
      initAndroidImportListeners((id) => {
        const path = `/read/${id}`;
        const currentPath = router.state.location.pathname;
        if (currentPath !== path) void router.navigate(path, { replace: currentPath.startsWith("/read/") });
      });
      // Resume work that an earlier shutdown interrupted, and flag moved files.
      resumePendingPdfWork(useLibrary.getState().documents);
      void resumeInterruptedOcr(useLibrary.getState().documents);
      api.checkMissingFiles().then((n) => { if (n) void useLibrary.getState().refreshDocuments(); }).catch(() => {});
    })();
  }, []);

  useEffect(() => {
    if (!isAndroidApp()) return;
    const root = document.documentElement;
    let previousColor: string | undefined;
    const syncBars = () => {
      const path = router.state.location.pathname;
      const color = path.startsWith("/read/")
        ? readingPalette(useSettings.getState().values["reading.theme"]).bg
        : getComputedStyle(root).getPropertyValue("--bg").trim();
      if (color === previousColor) return;
      previousColor = color;
      setAndroidSystemBars(color);
    };
    syncBars();
    const theme = new MutationObserver(syncBars);
    theme.observe(root, { attributes: true, attributeFilter: ["class", "data-palette"] });
    const stopRoute = router.subscribe(syncBars);
    const stopSettings = useSettings.subscribe((state, previous) => {
      if (state.values["reading.theme"] !== previous.values["reading.theme"]) syncBars();
    });
    let disposed = false;
    let stopBack: (() => void) | undefined;
    void listenAndroidBack(() => router.state.location.pathname === "/").then((stop) => {
      if (disposed) stop();
      else stopBack = stop;
    }).catch((e) => console.warn("Could not listen for Android Back", e));
    return () => {
      disposed = true;
      stopBack?.();
      stopRoute();
      stopSettings();
      theme.disconnect();
    };
  }, []);

  // Desktop: warn before quitting while OCR is running (it would resume next launch).
  useEffect(() => {
    if (!isTauri() || isMobile()) return;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const { ask } = await import("@tauri-apps/plugin-dialog");
      unlisten = await getCurrentWindow().onCloseRequested(async (e) => {
        if (!isOcrRunning()) return;
        e.preventDefault();
        const quit = await ask("BookShelf is still recognising text in a scanned book. If you quit now, it will continue from the same page next time you open BookShelf.", {
          title: "Text recognition is running",
          kind: "warning",
          okLabel: "Quit anyway",
          cancelLabel: "Keep running",
        });
        if (quit) await getCurrentWindow().destroy();
      });
    })();
    return () => unlisten?.();
  }, []);

  return (
    <TooltipProvider delayDuration={400} skipDelayDuration={200}>
      <RouterProvider router={router} />
      <DocumentDialogs />
      <OcrDialog />
      <EyeComfortOverlay />
      <Tour />
      <Toaster
        position="bottom-right"
        offset={toastOffset}
        mobileOffset={toastOffset}
        toastOptions={{
          classNames: {
            toast: "!bg-surface !text-fg !border-border !shadow-lg !rounded-xl !font-sans",
            description: "!text-muted whitespace-pre-line",
            actionButton: "!bg-accent !text-accent-fg",
          },
        }}
      />
    </TooltipProvider>
  );
}
