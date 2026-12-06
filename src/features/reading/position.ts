import { useReader } from "@/features/reading/store";
import { api } from "@/services/api";
import { useLibrary } from "@/stores/library";
import { debounce } from "@/utils";

let pendingWrite: Promise<void> | undefined;

function savePosition(docId: string, locator: string, progress: number) {
  const write = () => api.saveReadingPosition(docId, locator, progress);
  // An older debounced write must finish before the final position can replace it.
  const saved = pendingWrite ? pendingWrite.catch(() => {}).then(write) : write();
  pendingWrite = saved;
  const clear = () => { if (pendingWrite === saved) pendingWrite = undefined; };
  void saved.then(clear, clear);

  const document = useLibrary.getState().byId[docId];
  if (document) useLibrary.getState().upsertDocuments([{ ...document, progress, openedAt: Date.now() }]);
  return saved;
}

export const scheduleReadingPosition = debounce((docId: string, locator: string, progress: number) => {
  void savePosition(docId, locator, progress).catch(() => {});
}, 800);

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
