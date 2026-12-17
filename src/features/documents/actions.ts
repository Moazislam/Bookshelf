import { ask } from "@/components/ui/ConfirmDialog";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { api, errorMessage, isMobile } from "@/services/api";
import { refreshLibrary, useLibrary } from "@/stores/library";
import { enqueuePdfProcessing } from "@/services/pdfProcessing";
import { flushUndoRemovals, queueUndoRemoval } from "@/features/undoRemoval";
import type { Document, DocumentPatch, ReadingStatus } from "@/types";
import { FORMAT_LABEL, STATUS_LABEL } from "@/utils";

async function guard<T>(p: Promise<T>, failMsg: string): Promise<T | undefined> {
  try {
    return await p;
  } catch (e) {
    toast.error(failMsg, { description: errorMessage(e) });
    return undefined;
  }
}

export async function updateDocuments(ids: string[], patch: DocumentPatch) {
  const docs = await guard(api.updateDocuments(ids, patch), "Could not update document");
  if (docs) useLibrary.getState().upsertDocuments(docs);
  return docs;
}

export const toggleFavorite = (doc: Document) => updateDocuments([doc.id], { favorite: !doc.favorite });

export async function setStatus(ids: string[], status: ReadingStatus) {
  const r = await updateDocuments(ids, { status });
  if (r && ids.length > 1) toast.success(`Marked ${ids.length} documents as ${STATUS_LABEL[status].toLowerCase()}`);
}

export async function setFavorite(ids: string[], favorite: boolean) {
  await updateDocuments(ids, { favorite });
}

const membershipKeys = (ids: string[], collectionId: string) => ids.map((id) => `${collectionId}:${id}`);

async function addMemberships(ids: string[], collectionId: string) {
  // A new add to the same collection must follow any queued removal of that membership.
  await flushUndoRemovals(membershipKeys(ids, collectionId));
  await api.addDocumentsToCollection(ids, collectionId);
  return true;
}

export async function addToCollection(ids: string[], collectionId: string, name?: string) {
  if (await guard(addMemberships(ids, collectionId), "Could not add to collection")) {
    await refreshLibrary();
    if (name) toast.success(ids.length === 1 ? `Added to ${name}` : `Added ${ids.length} documents to ${name}`);
  }
}

export function removeFromCollection(ids: string[], collectionId: string) {
  const removal = useLibrary.getState().stageRemoval(ids, collectionId);
  if (!removal) return;
  // Say which collection, so this doesn't read like the book left the library.
  const name = useLibrary.getState().collections.find((c) => c.id === collectionId)?.name ?? "the collection";
  queueUndoRemoval({
    message: removal.ids.length === 1 ? `Removed from ${name}` : `${removal.ids.length} books removed from ${name}`,
    failureMessage: "Could not remove from collection",
    keys: membershipKeys(removal.ids, collectionId),
    restore: () => removal.settle(false),
    commit: async () => {
      await api.removeDocumentsFromCollection(removal.ids, collectionId);
      removal.settle(true);
      void useLibrary
        .getState()
        .refreshCollections()
        .catch((e) => console.warn("Could not refresh collections", e));
    },
  });
}

export function toggleCollection(doc: Document, collectionId: string) {
  if (doc.collectionIds.includes(collectionId)) removeFromCollection([doc.id], collectionId);
  else return addToCollection([doc.id], collectionId);
}

export async function saveCollectionChanges(id: string, previous: string[], next: string[]) {
  await Promise.all(next.filter((c) => !previous.includes(c)).map((c) => addMemberships([id], c)));
  for (const c of previous) {
    if (!next.includes(c)) removeFromCollection([id], c);
  }
}

export async function addTag(ids: string[], tagId: string) {
  if ((await guard(api.addTagToDocuments(ids, tagId), "Could not add tag")) !== undefined) await refreshLibrary();
}

export function removeFromLibrary(ids: string[]) {
  const removal = useLibrary.getState().stageRemoval(ids);
  if (!removal) return;
  queueUndoRemoval({
    message: removal.ids.length === 1 ? "Book removed" : `${removal.ids.length} books removed`,
    failureMessage: "Could not remove books",
    restore: () => removal.settle(false),
    commit: async () => {
      await api.removeDocuments(removal.ids, false);
      removal.settle(true);
      void refreshLibrary().catch((e) => console.warn("Could not refresh library", e));
    },
  });
}

export async function removeDocumentsAndFiles(ids: string[]) {
  // On phones BookShelf stores its own copy of each book; removing it frees that space.
  // The file the user originally picked (e.g. in Downloads) is never touched.
  const mobile = isMobile();
  const r = await guard(api.removeDocuments(ids, true), "Could not remove documents");
  if (!r) return false;
  useLibrary.getState().dropDocuments(ids);
  void refreshLibrary().catch((e) => console.warn("Could not refresh library", e));
  if (mobile) {
    if (r.failed.length) toast.error("Some stored copies could not be deleted", { description: r.failed.slice(0, 3).join("\n") });
    toast.success(`Removed ${r.removed} document${r.removed === 1 ? "" : "s"} from your library`, {
      description: "The original files on your device were not touched.",
    });
    return true;
  }
  if (r.failed.length) {
    toast.error("Some files could not be moved to the Recycle Bin", { description: r.failed.slice(0, 3).join("\n") });
  }
  toast.success(
    `Removed ${r.removed} document${r.removed === 1 ? "" : "s"} and moved ${r.trashed} file${r.trashed === 1 ? "" : "s"} to the Recycle Bin`,
  );
  return true;
}

export async function changeCover(doc: Document) {
  const path = await open({
    title: "Choose a cover image",
    filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp"] }],
  });
  if (!path || Array.isArray(path)) return;
  const d = await guard(api.setCoverFromFile(doc.id, path), "Could not set cover");
  if (d) {
    useLibrary.getState().upsertDocuments([d]);
    toast.success("Cover updated");
  }
}

export async function revealDocument(doc: Document) {
  await guard(api.revealDocument(doc.id), "Could not open the folder");
}

export async function relinkDocument(doc: Document) {
  const path = await guard(
    open({
      title: `Locate “${doc.fileName}”`,
      filters: [{ name: FORMAT_LABEL[doc.format], extensions: doc.format === "md" ? ["md", "markdown"] : [doc.format] }],
    }),
    "Could not open the file picker",
  );
  if (!path || Array.isArray(path)) return;
  let r = await guard(api.relinkDocument(doc.id, path, false), "Could not relink");
  if (!r) return;
  if (!r.hashMatches && !r.document) {
    const ok = await ask("This file's contents differ from the original. Highlights may no longer line up exactly. Link it anyway?", {
      title: "Different file",
      okLabel: "Link anyway",
    });
    if (!ok) return;
    r = await guard(api.relinkDocument(doc.id, path, true), "Could not relink");
  }
  if (r?.document) {
    useLibrary.getState().upsertDocuments([r.document]);
    if (r.document.format === "pdf" && (!r.document.metadataReady || !r.document.textIndexed)) enqueuePdfProcessing([r.document.id]);
    toast.success("File located", { description: r.document.path });
  }
}
