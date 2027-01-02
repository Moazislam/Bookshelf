import { useCallback, useEffect, useRef, useState } from "react";
import { visibleReaderItems } from "@/features/reading/readerDeletion";
import { useReader } from "@/features/reading/store";
import { api } from "@/services/api";
import { sync } from "@/services/sync";
import { useSync } from "@/stores/sync";
import type { SyncedPositionNotice } from "./PositionSyncBar";

export function useReaderSync(docId: string | undefined, readerReady: boolean) {
  const [syncedPosition, setSyncedPosition] = useState<SyncedPositionNotice | null>(null);
  const [barDismissed, setBarDismissed] = useState(false);
  const lastApplied = useSync((s) => s.lastApplied);
  const location = useReader((s) => s.location);
  const set = useReader((s) => s.set);
  const handledSyncRev = useRef(lastApplied.revision);

  // Refresh highlights, bookmarks and check for a newer reading position after sync applies changes.
  useEffect(() => {
    if (!readerReady || !docId) return;
    if (lastApplied.revision === handledSyncRev.current) return;
    const rev = lastApplied.revision;
    if (lastApplied.documents.length > 0 && !lastApplied.documents.includes(docId)) {
      handledSyncRev.current = rev;
      return;
    }
    let alive = true;
    void (async () => {
      const [loadedHighlights, bm, pos] = await Promise.all([
        api.listHighlights(docId),
        api.listBookmarks(docId),
        api.getReadingPosition(docId),
      ]);
      if (!alive || useReader.getState().doc?.id !== docId) return;
      set({ highlights: visibleReaderItems(loadedHighlights), bookmarks: visibleReaderItems(bm) });
      const current = useReader.getState().location;
      if (pos && current && pos.locator !== current.locator && useSync.getState().status?.enabled) {
        const device = await sync.positionDevice(docId).catch(() => null);
        if (!alive || useReader.getState().doc?.id !== docId) return;
        const latestLoc = useReader.getState().location;
        if (device && latestLoc && pos.locator !== latestLoc.locator) {
          const movesBackwards = pos.progress < latestLoc.progress - 0.005;
          setSyncedPosition({
            locator: pos.locator,
            progress: pos.progress,
            device,
            shownAtLocator: latestLoc.locator,
            movesBackwards,
          });
          setBarDismissed(false);
        }
      }
      handledSyncRev.current = rev;
    })().catch((e) => console.warn("Could not refresh reader after sync", e));
    return () => {
      alive = false;
    };
  }, [docId, lastApplied, readerReady, set]);

  // Hide the bar if the user reads on, while keeping the jump available in the reader menu
  // until the reader reaches that locator or closes the book.
  useEffect(() => {
    if (!syncedPosition || !location) return;
    if (location.locator === syncedPosition.locator) {
      setSyncedPosition(null);
      setBarDismissed(false);
    } else if (location.locator !== syncedPosition.shownAtLocator) {
      setBarDismissed(true);
    }
  }, [location, syncedPosition]);

  const dismissBar = useCallback(() => setBarDismissed(true), []);
  const clearSyncedPosition = useCallback(() => {
    setSyncedPosition(null);
    setBarDismissed(false);
  }, []);

  return { syncedPosition, barDismissed, dismissBar, clearSyncedPosition, setSyncedPosition };
}
