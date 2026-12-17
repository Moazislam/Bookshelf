import { create } from "zustand";
import { reportAction } from "@/features/feedback/report";
import { api, errorMessage } from "@/services/api";
import type { Collection, Document, Tag } from "@/types";
import { toast } from "sonner";

interface LibraryState {
  loaded: boolean;
  /** The initial load failed, so `documents` says nothing about whether the library is empty. */
  loadFailed: boolean;
  documents: Document[];
  byId: Record<string, Document>;
  collections: Collection[];
  tags: Tag[];
  loadAll: () => Promise<void>;
  refreshDocuments: () => Promise<void>;
  refreshCollections: () => Promise<void>;
  refreshTags: () => Promise<void>;
  upsertDocuments: (docs: Document[]) => void;
  dropDocuments: (ids: string[]) => void;
  stageRemoval: (ids: string[], collectionId?: string) => { ids: string[]; settle: (committed: boolean) => void } | null;
}

const index = (docs: Document[]) => Object.fromEntries(docs.map((d) => [d.id, d]));

let savedDocuments: Document[] = [];
let removalRevision = 0;
const pending = new Set<{ ids: Set<string>; collectionId?: string }>();

function visibleDocuments() {
  // Apply pending removals to fresh data too, so a background refresh cannot undo the preview.
  const documents = pending.size
    ? savedDocuments.flatMap((doc) => {
        let collectionIds = doc.collectionIds;
        for (const removal of pending) {
          if (!removal.ids.has(doc.id)) continue;
          if (!removal.collectionId) return [];
          collectionIds = collectionIds.filter((id) => id !== removal.collectionId);
        }
        return [collectionIds === doc.collectionIds ? doc : { ...doc, collectionIds }];
      })
    : savedDocuments;
  return { documents, byId: index(documents) };
}

export const useLibrary = create<LibraryState>((set, get) => ({
  loaded: false,
  loadFailed: false,
  documents: [],
  byId: {},
  collections: [],
  tags: [],

  loadAll: async () => {
    try {
      const revision = removalRevision;
      const { documents, collections, tags } = await api.loadLibrary();
      if (revision === removalRevision) savedDocuments = documents;
      set({ ...visibleDocuments(), collections, tags, loaded: true, loadFailed: false });
    } catch (e) {
      set({ loaded: true, loadFailed: true });
      toast.error("Could not load your library", { description: errorMessage(e), action: reportAction("Could not load your library", e) });
    }
  },
  refreshDocuments: async () => {
    const revision = removalRevision;
    const documents = await api.listDocuments();
    if (revision !== removalRevision) return;
    savedDocuments = documents;
    set(visibleDocuments());
  },
  refreshCollections: async () => set({ collections: await api.listCollections() }),
  refreshTags: async () => set({ tags: await api.listTags() }),
  upsertDocuments: (docs) => {
    const map = index(savedDocuments);
    const existing = new Set(savedDocuments.map((d) => d.id));
    for (const d of docs) map[d.id] = d;
    savedDocuments = [...docs.filter((d) => !existing.has(d.id)), ...savedDocuments.map((d) => map[d.id])];
    set(visibleDocuments());
  },
  dropDocuments: (ids) => {
    const drop = new Set(ids);
    savedDocuments = savedDocuments.filter((d) => !drop.has(d.id));
    removalRevision++;
    set(visibleDocuments());
  },
  stageRemoval: (ids, collectionId) => {
    const byId = get().byId;
    const matches = new Set(ids.filter((id) => byId[id] && (!collectionId || byId[id].collectionIds.includes(collectionId))));
    if (!matches.size) return null;
    const removal = { ids: matches, collectionId };
    pending.add(removal);
    set(visibleDocuments());
    return {
      ids: [...matches],
      settle: (committed) => {
        if (!pending.delete(removal)) return;
        if (committed) {
          savedDocuments = collectionId
            ? savedDocuments.map((d) =>
                matches.has(d.id) ? { ...d, collectionIds: d.collectionIds.filter((id) => id !== collectionId) } : d,
              )
            : savedDocuments.filter((d) => !matches.has(d.id));
          removalRevision++;
        }
        set(visibleDocuments());
      },
    };
  },
}));

/** Refresh docs + collection/tag counts after a mutation that may affect them. */
export async function refreshLibrary() {
  const s = useLibrary.getState();
  await Promise.all([s.refreshDocuments(), s.refreshCollections(), s.refreshTags()]);
}
