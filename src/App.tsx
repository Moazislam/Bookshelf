import { checkWeeklyBackup } from "@/services/backup";
import { ask, ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useEffect, useSyncExternalStore, type ComponentType } from "react";
import { createHashRouter, Navigate, RouterProvider } from "react-router-dom";
import { Toaster } from "sonner";
import { AppShell } from "@/components/layout/AppShell";
import { RouteError } from "@/components/layout/RouteError";
import { EyeComfortOverlay } from "@/components/layout/EyeComfort";
import { ImportTarget } from "@/features/documents/ImportTarget";
import { DocumentDialogs } from "@/components/library/DocumentDialogs";
import { Spinner, TooltipProvider } from "@/components/ui";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { ownTitleBar } from "@/components/layout/WindowControls";
import { DashboardPage } from "@/pages/Dashboard";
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
import { WhatsNew } from "@/features/whatsNew/WhatsNew";
import { FeedbackDialog } from "@/features/feedback/FeedbackDialog";
import { SyncDialogs } from "@/features/sync/SyncDialogs";
import { initSync } from "@/stores/sync";
import { api, isMobile, isTauri } from "@/services/api";
import { flushUndoRemovals, hasUndoRemovals } from "@/features/undoRemoval";

/** Shown while a lazily loaded page arrives on a cold start, so the shell renders straight away. */
function PageLoading() {
  return (
    <div role="status" aria-label="Loading" className="grid min-h-[40vh] place-items-center text-muted">
      <Spinner />
    </div>
  );
}

const page = (load: () => Promise<ComponentType>) => ({ lazy: async () => ({ Component: await load() }), HydrateFallback: PageLoading });

const router = createHashRouter([
  {
    path: "/",
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <DashboardPage /> },
      { path: "library", ...page(async () => (await import("@/pages/Library")).LibraryPage) },
      { path: "reading", ...page(async () => (await import("@/pages/Library")).ReadingPage) },
      { path: "favorites", ...page(async () => (await import("@/pages/Library")).FavoritesPage) },
      { path: "collections", ...page(async () => (await import("@/pages/Collections")).CollectionsPage) },
      { path: "collections/:id", ...page(async () => (await import("@/pages/Collections")).CollectionDetailPage) },
      { path: "notes", ...page(async () => (await import("@/pages/Notes")).NotesPage) },
      { path: "assistant", ...page(async () => (await import("@/pages/Assistant")).AssistantPage) },
      { path: "history", ...page(async () => (await import("@/pages/History")).HistoryPage) },
      { path: "stats", ...page(async () => (await import("@/pages/Statistics")).StatisticsPage) },
      { path: "settings", ...page(async () => (await import("@/pages/Settings")).SettingsPage) },
    ],
  },
  { path: "/read/:id", ...page(async () => (await import("@/pages/Reader")).ReaderPage), errorElement: <RouteError /> },
  { path: "*", element: <Navigate to="/" replace /> },
]);

const subscribePath = (cb: () => void) => router.subscribe(cb);
const getPath = () => router.state.location.pathname;

export default function App({ initialLoad }: { initialLoad: Promise<unknown> | null }) {
  useEffect(() => {
    if (!initialLoad) return;
    let active = true;
    void initialLoad.then(() => {
      if (!active) return;
      // The Android fast path may finish loading before React mounts. Count
      // the same two frames only once the shell is mounted and data is ready.
      if (!useLibrary.getState().loadFailed) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (active) void api.libraryPainted().catch(() => {});
          }),
        );
      }
      void checkWeeklyBackup();
      void initSync();
    });
    const timer = window.setInterval(() => void checkWeeklyBackup(), 3600000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [initialLoad]);
  const pathname = useSyncExternalStore(subscribePath, getPath);
  const direction = useSettings((s) => s.direction);
  const phone = usePhoneLayout();
  const toastAtTop = phone && (pathname === "/" || pathname === "/library");
  // Keep persistent import errors below the Activity button used to resolve them.
  const toastOffset = toastAtTop
    ? { top: `calc(${ownTitleBar() ? "6.25rem" : "4.75rem"} + env(safe-area-inset-top, 0px))` }
    : phone && !pathname.startsWith("/read/")
      ? { bottom: "calc(4.75rem + env(safe-area-inset-bottom, 0px))" }
      : undefined;
  const toastSide = direction === "rtl" ? "left" : "right";

  useEffect(() => {
    const { refreshDirection } = useSettings.getState();
    window.addEventListener("languagechange", refreshDirection);
    const onNavigateSettings = (event: Event) => {
      const section = (event as CustomEvent<string>).detail;
      void router.navigate("/settings", { state: { section } });
    };
    window.addEventListener("bookshelf:navigate-settings", onNavigateSettings);
    return () => {
      window.removeEventListener("languagechange", refreshDirection);
      window.removeEventListener("bookshelf:navigate-settings", onNavigateSettings);
    };
  }, []);

  useEffect(() => {
    if (!initialLoad) return;
    let disposed = false;
    (async () => {
      await Promise.all([initialLoad, initImportListeners().catch((error) => console.warn("Import notifications unavailable", error))]);
      if (disposed) return;
      initAndroidImportListeners((id) => {
        const path = `/read/${id}`;
        const currentPath = router.state.location.pathname;
        if (currentPath !== path) void router.navigate(path, { replace: currentPath.startsWith("/read/") });
      });
      // Resume work that an earlier shutdown interrupted, and flag moved files.
      const resume = () => {
        if (disposed) return;
        startUpdateChecker();
        const { documents } = useLibrary.getState();
        if (!documents.length) return;
        resumePendingPdfWork(documents);
        void resumeInterruptedOcr(documents);
        api
          .checkMissingFiles()
          .then((n) => {
            if (n) void useLibrary.getState().refreshDocuments();
          })
          .catch(() => {});
      };
      if ("requestIdleCallback" in window) requestIdleCallback(resume, { timeout: 1500 });
      else setTimeout(resume, 150);
    })();
    return () => {
      disposed = true;
    };
  }, [initialLoad]);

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
    void listenAndroidBack(() => router.state.location.pathname === "/")
      .then((stop) => {
        if (disposed) stop();
        else stopBack = stop;
      })
      .catch((e) => console.warn("Could not listen for Android Back", e));
    return () => {
      disposed = true;
      stopBack?.();
      stopRoute();
      stopSettings();
      theme.disconnect();
    };
  }, []);

  useEffect(() => {
    let pathname = getPath();
    const flush = () => {
      void flushUndoRemovals();
    };
    const stopRoute = router.subscribe(({ location }) => {
      if (pathname === location.pathname) return;
      pathname = location.pathname;
      flush();
    });
    window.addEventListener("pagehide", flush);
    return () => {
      stopRoute();
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  // Desktop can wait for removals before WebView teardown, even when pagehide runs late.
  useEffect(() => {
    if (!isTauri() || isMobile()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let closing = false;
    void (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const appWindow = getCurrentWindow();
      const stop = await appWindow.onCloseRequested(async (e) => {
        const recognising = isOcrRunning();
        if (!closing && !recognising && !hasUndoRemovals()) return;
        e.preventDefault();
        if (closing) return;
        closing = true;
        try {
          if (
            recognising &&
            !(await ask(
              "BookShelf is still recognising text in a scanned book. If you quit now, it will continue from the same page next time you open BookShelf.",
              {
                title: "Text recognition is running",
                okLabel: "Quit anyway",
                cancelLabel: "Keep running",
              },
            ))
          )
            return;
          await flushUndoRemovals();
          await appWindow.destroy();
        } catch (err) {
          console.warn("Could not close the window", err);
        } finally {
          closing = false;
        }
      });
      if (disposed) stop();
      else unlisten = stop;
    })().catch((err) => console.warn("Could not listen for window close", err));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return (
    <TooltipProvider delayDuration={400} skipDelayDuration={200}>
      <RouterProvider router={router} />
      <DocumentDialogs />
      <ImportTarget />
      <OcrDialog />
      <EyeComfortOverlay />
      <Tour pathname={pathname} />
      <WhatsNew pathname={pathname} />
      <FeedbackDialog />
      <SyncDialogs />
      <ConfirmDialog />
      <Toaster
        dir={direction}
        position={`${toastAtTop ? "top" : "bottom"}-${toastSide}`}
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
