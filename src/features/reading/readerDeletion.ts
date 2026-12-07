import { create } from "zustand";
import { api } from "@/services/api";
import { queueUndoRemoval } from "@/features/undoRemoval";
import type { Bookmark, Highlight } from "@/types";
import { useReader } from "./store";

const useHiddenItems = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }));

export function visibleReaderItems<T extends { id: string }>(items: T[], hidden = useHiddenItems.getState().ids): T[] {
  return hidden.size ? items.filter((item) => !hidden.has(item.id)) : items;
}

export function useVisibleReaderItems<T extends { id: string }>(items: T[] | null): T[] | null {
  const hidden = useHiddenItems((s) => s.ids);
  return items && visibleReaderItems(items, hidden);
}

function scheduleDeletion(
  kind: "highlight" | "bookmark" | "note",
  id: string,
  remove: () => Promise<void>,
  effects?: { hide: () => void; restore: () => void },
) {
  const { ids } = useHiddenItems.getState();
  if (ids.has(id)) return;
  useHiddenItems.setState({ ids: new Set(ids).add(id) });
  effects?.hide();
  // The shared queue also commits on route changes, page unload and window close.
  queueUndoRemoval({
    message: `${kind[0].toUpperCase()}${kind.slice(1)} deleted`,
    failureMessage: `Could not delete ${kind}`,
    restore: () => {
      const next = new Set(useHiddenItems.getState().ids);
      next.delete(id);
      useHiddenItems.setState({ ids: next });
      effects?.restore();
    },
    // Keep successfully deleted IDs hidden from any read that was already in flight.
    commit: remove,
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
