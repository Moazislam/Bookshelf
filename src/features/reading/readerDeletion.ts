import { toast } from "sonner";
import { create } from "zustand";
import { api, errorMessage } from "@/services/api";
import type { Bookmark, Highlight } from "@/types";
import { useReader } from "./store";

const useHiddenItems = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }));
const pending = new Map<string, () => void>();

export function visibleReaderItems<T extends { id: string }>(items: T[], hidden = useHiddenItems.getState().ids): T[] {
  return hidden.size ? items.filter((item) => !hidden.has(item.id)) : items;
}

export function useVisibleReaderItems<T extends { id: string }>(items: T[] | null): T[] | null {
  const hidden = useHiddenItems((s) => s.ids);
  return items && visibleReaderItems(items, hidden);
}

function flushReaderDeletions() {
  pending.forEach((commit) => commit());
}

function finish(id: string) {
  const existed = pending.delete(id);
  if (!pending.size) {
    window.removeEventListener("beforeunload", flushReaderDeletions);
    window.removeEventListener("pagehide", flushReaderDeletions);
  }
  return existed;
}

function scheduleDeletion(
  kind: "highlight" | "bookmark" | "note",
  id: string,
  remove: () => Promise<void>,
  effects?: { hide: () => void; restore: () => void },
) {
  const { ids } = useHiddenItems.getState();
  if (ids.has(id)) return;
  const restore = () => {
    const next = new Set(useHiddenItems.getState().ids);
    next.delete(id);
    useHiddenItems.setState({ ids: next });
    effects?.restore();
  };
  const commit = () => {
    if (!finish(id)) return;
    // Keep successfully deleted IDs hidden from any read that was already in flight.
    void remove().catch((error) => {
      restore();
      toast.error(`Could not delete ${kind}`, { description: errorMessage(error) });
    });
  };

  if (!pending.size) {
    window.addEventListener("beforeunload", flushReaderDeletions);
    window.addEventListener("pagehide", flushReaderDeletions);
  }
  pending.set(id, commit);
  useHiddenItems.setState({ ids: new Set(ids).add(id) });
  effects?.hide();

  toast(`${kind[0].toUpperCase()}${kind.slice(1)} deleted`, {
    duration: 6000,
    classNames: { actionButton: "max-md:!min-h-11 max-md:!min-w-11" },
    action: { label: "Undo", onClick: () => { if (finish(id)) restore(); } },
    onAutoClose: commit,
    onDismiss: commit,
  });
}

function restoreInReadingOrder<T extends { id: string; sortKey: number; createdAt: number }>(items: T[], item: T) {
  return items.some((x) => x.id === item.id)
    ? items
    : [...items, item].sort((a, b) => a.sortKey - b.sortKey || a.createdAt - b.createdAt);
}

export function deleteReaderHighlight(highlight: Highlight) {
  scheduleDeletion("highlight", highlight.id, () => api.deleteHighlight(highlight.id), {
    hide: () => {
      const { highlights, activeHighlight, set } = useReader.getState();
      set({
        highlights: visibleReaderItems(highlights),
        activeHighlight: activeHighlight?.id === highlight.id ? null : activeHighlight,
      });
    },
    restore: () => {
      const { doc, highlights, set } = useReader.getState();
      if (doc?.id === highlight.documentId) set({ highlights: restoreInReadingOrder(highlights, highlight) });
    },
  });
}

export function deleteReaderBookmark(bookmark: Bookmark) {
  scheduleDeletion("bookmark", bookmark.id, () => api.deleteBookmark(bookmark.id), {
    hide: () => {
      const { bookmarks, set } = useReader.getState();
      set({ bookmarks: visibleReaderItems(bookmarks) });
    },
    restore: () => {
      const { doc, bookmarks, set } = useReader.getState();
      if (doc?.id === bookmark.documentId) set({ bookmarks: restoreInReadingOrder(bookmarks, bookmark) });
    },
  });
}

export function deleteReaderNote(id: string) {
  scheduleDeletion("note", id, () => api.deleteNote(id));
}
