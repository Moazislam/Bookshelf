import { useReader, type ReaderLocation } from "@/features/reading/store";
import { api } from "@/services/api";
import { useLibrary } from "@/stores/library";
import { debounce } from "@/utils";

let pendingWrite: Promise<void> | undefined;

function savePosition(docId: string, locator: string, progress: number) {
  const write = () => api.saveReadingPosition(docId, locator, progress);
  // An older debounced write must finish before the final position can replace it.
  const saved = pendingWrite ? pendingWrite.catch(() => {}).then(write) : write();
  pendingWrite = saved;
  const clear = () => {
    if (pendingWrite === saved) pendingWrite = undefined;
  };
  void saved.then(clear, clear);

  const document = useLibrary.getState().byId[docId];
  if (document) useLibrary.getState().upsertDocuments([{ ...document, progress, openedAt: Date.now() }]);
  return saved;
}

export const scheduleReadingPosition = debounce((docId: string, locator: string, progress: number) => {
  void savePosition(docId, locator, progress).catch(() => {});
}, 800);

export function watchPositionOnExit(docId: string) {
  let saved: ReaderLocation | null = null;
  let discarded = false;
  const onUnload = async () => {
    const { doc, location } = useReader.getState();
    saved = null;
    if (doc?.id !== docId || !location) return;
    try {
      await flushReadingPosition(docId);
      saved = location;
    } catch {
      // Allow the following visibility change to retry.
    }
  };
  const onPageHide = (event: PageTransitionEvent) => {
    discarded = !event.persisted;
  };
  const onVisibility = () => {
    if (document.visibilityState !== "hidden") return;
    // Android may send hidden after pagehide. A redundant native reply can
    // then reach the replacement WebView before its bridge is initialized.
    if (discarded && saved && saved === useReader.getState().location) return;
    void flushReadingPosition(docId).catch(() => {});
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("beforeunload", onUnload);
  window.addEventListener("pagehide", onPageHide);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("beforeunload", onUnload);
    window.removeEventListener("pagehide", onPageHide);
  };
}

export async function flushReadingPosition(docId?: string) {
  scheduleReadingPosition.cancel();
  let { doc, location } = useReader.getState();
  while (doc && location && (docId === undefined || doc.id === docId)) {
    await savePosition(doc.id, location.locator, location.progress);
    if (docId !== undefined) return;
    const latest = useReader.getState();
    if (latest.doc === doc && latest.location === location) return;
    // A page can turn while the save is in flight.
    scheduleReadingPosition.cancel();
    ({ doc, location } = latest);
  }
  await pendingWrite;
}
