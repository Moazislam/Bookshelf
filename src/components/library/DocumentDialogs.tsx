import { Picker } from "@/components/ui/Picker";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { toast } from "sonner";
import { ImagePlus, TriangleExclamationPoint } from "lucide-react";
import { Button, Dialog, DialogContent, DialogFooter, Field, Input, Textarea } from "@/components/ui";
import { DocumentCover } from "./DocumentCover";
import { useExitValue } from "./useExitValue";
import { TagPicker } from "./TagPicker";
import { collectionOptions } from "./CollectionDialog";
import { useLibrary, refreshLibrary } from "@/stores/library";
import { useSync } from "@/stores/sync";
import { remoteDeviceLabel } from "@/features/sync/helpers";
import { api, errorMessage, isMobile } from "@/services/api";
import { changeCover, removeDocumentsAndFiles, removeFromLibrary, saveCollectionChanges } from "@/features/documents/actions";
import { cn, formatBytes, formatDate, FORMAT_LABEL, STATUSES, STATUS_LABEL, swatch } from "@/utils";
import type { ReadingStatus } from "@/types";

interface DialogState {
  editId: string | null;
  removeIds: string[];
  // The control that opened the dialog most recently; kept after close so focus can return to it.
  opener: HTMLElement | null;
  openEdit: (id: string) => void;
  openRemove: (ids: string[]) => void;
  close: () => void;
}
const activeControl = () => {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
};
export const useDocDialogs = create<DialogState>((set) => ({
  editId: null,
  removeIds: [],
  opener: null,
  openEdit: (editId) => set({ editId, opener: activeControl() }),
  openRemove: (removeIds) => set({ removeIds, opener: activeControl() }),
  close: () => set({ editId: null, removeIds: [] }),
}));

// Radix sends focus back to its Dialog.Trigger, and these dialogs have none, so focus would fall to <body>.
// Return it to the control that opened the dialog, or to a row of the affected documents when that control is gone.
function returnFocusTo(ids: string[]) {
  return (event: Event) => {
    event.preventDefault();
    const { opener } = useDocDialogs.getState();
    const row = Array.from(document.querySelectorAll<HTMLElement>("[data-book-target]")).find((el) =>
      ids.includes(el.dataset.bookTarget ?? ""),
    );
    // After a delete neither exists: land on the library, as AppShell does when a book closes.
    const fallback = document.querySelector<HTMLElement>("#main-scroll [data-book-target]") ?? document.getElementById("main-scroll");
    (opener?.isConnected ? opener : (row ?? fallback))?.focus();
  };
}

export function requestLibraryRemoval(ids: string[]) {
  if (isMobile()) useDocDialogs.getState().openRemove(ids);
  else removeFromLibrary(ids);
}

function EditDocumentDialog() {
  const id = useDocDialogs((s) => s.editId);
  const close = useDocDialogs((s) => s.close);
  const liveDoc = useLibrary((s) => (id ? s.byId[id] : undefined));
  // Keep the last document on screen while the dialog fades out.
  const doc = useExitValue(liveDoc);
  const collections = useLibrary((s) => s.collections);
  const syncPeers = useSync((s) => s.status?.peers);
  const [form, setForm] = useState({
    title: "",
    author: "",
    description: "",
    publisher: "",
    published: "",
    language: "",
    status: "unread" as ReadingStatus,
  });
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [collectionIds, setCollectionIds] = useState<string[]>([]);
  const originalCollections = useRef<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (liveDoc) {
      const doc = liveDoc;
      setForm({
        title: doc.title,
        author: doc.author ?? "",
        description: doc.description ?? "",
        publisher: doc.publisher ?? "",
        published: doc.published ?? "",
        language: doc.language ?? "",
        status: doc.status,
      });
      setTagIds(doc.tagIds);
      setCollectionIds(doc.collectionIds);
      originalCollections.current = doc.collectionIds;
    }
    // only when the dialog opens for a document
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (!doc) return null;
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm({ ...form, [k]: e.target.value });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) return;
    setBusy(true);
    try {
      await api.updateDocuments([doc.id], form);
      await api.setDocumentTags(doc.id, tagIds);
      await saveCollectionChanges(doc.id, originalCollections.current, collectionIds);
      await refreshLibrary();
      toast.success("Details saved");
      close();
    } catch (err) {
      toast.error("Could not save", { description: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!liveDoc} onOpenChange={(o) => !o && !busy && close()}>
      <DialogContent title="Edit details" wide onCloseAutoFocus={returnFocusTo([doc.id])}>
        <form onSubmit={save} className="grid grid-cols-[150px_1fr] gap-6 max-md:grid-cols-1">
          <div className="flex flex-col gap-2">
            <DocumentCover doc={doc} className="aspect-[2/3] w-full rounded-md shadow-md max-md:mx-auto max-md:w-24" />
            <Button size="sm" onClick={() => changeCover(doc)}>
              <ImagePlus /> Change cover
            </Button>
            <dl className="mt-2 space-y-1.5 text-[12px] text-muted">
              <div>
                <dt className="text-subtle">Format</dt>
                <dd>{FORMAT_LABEL[doc.format]}</dd>
              </div>
              <div>
                <dt className="text-subtle">Size</dt>
                <dd>
                  <bdi dir="ltr">{formatBytes(doc.fileSize)}</bdi>
                </dd>
              </div>
              {doc.pageCount != null && (
                <div>
                  <dt className="text-subtle">
                    {doc.format === "pptx" ? "Slides" : doc.format === "epub" || doc.format === "docx" ? "Sections" : "Pages"}
                  </dt>
                  <dd>
                    <bdi dir="ltr">{doc.pageCount}</bdi>
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-subtle">Added</dt>
                <dd>{formatDate(doc.addedAt)}</dd>
              </div>
              <div>
                <dt className="text-subtle">File</dt>
                <dd className="break-all selectable">{doc.remoteOnly ? remoteDeviceLabel(syncPeers) : <bdi dir="ltr">{doc.path}</bdi>}</dd>
              </div>
            </dl>
          </div>
          <div className="flex flex-col gap-3.5">
            <Field label="Title">
              <Input dir="auto" value={form.title} onChange={set("title")} autoFocus />
            </Field>
            <Field label="Author">
              <Input dir="auto" value={form.author} onChange={set("author")} placeholder="Unknown" />
            </Field>
            <div className="grid grid-cols-3 gap-3 max-sm:grid-cols-1">
              <Field label="Publisher">
                <Input dir="auto" value={form.publisher} onChange={set("publisher")} />
              </Field>
              <Field label="Published">
                <Input dir="ltr" value={form.published} onChange={set("published")} placeholder="YYYY" />
              </Field>
              <Field label="Language">
                <Input dir="ltr" value={form.language} onChange={set("language")} placeholder="en" />
              </Field>
            </div>
            <Field label="Description">
              <Textarea dir="auto" value={form.description} onChange={set("description")} className="min-h-24" />
            </Field>
            <Field label="Reading status">
              <Picker
                title="Reading status"
                className="w-full"
                value={form.status}
                onChange={(status) => setForm({ ...form, status })}
                options={STATUSES.map((id) => ({ id, label: STATUS_LABEL[id] }))}
              />
            </Field>
            <Field label="Tags">
              <TagPicker value={tagIds} onChange={setTagIds} />
            </Field>
            <Field label="Collections">
              {collections.length === 0 ? (
                <p className="text-[13px] text-subtle">No collections yet.</p>
              ) : (
                <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                  {collectionOptions(collections).map((c) => {
                    const on = collectionIds.includes(c.id);
                    const col = collections.find((x) => x.id === c.id)!;
                    return (
                      <button
                        type="button"
                        key={c.id}
                        onClick={() => setCollectionIds(on ? collectionIds.filter((x) => x !== c.id) : [...collectionIds, c.id])}
                        className={cn(
                          "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[13px] transition-colors",
                          on ? "border-accent/40 bg-accent-soft text-fg" : "border-border text-muted hover:text-fg",
                        )}
                      >
                        <span className="size-2 rounded-full" style={{ background: swatch(col.color) }} />
                        <bdi dir="auto">{c.label}</bdi>
                      </button>
                    );
                  })}
                </div>
              )}
            </Field>
            <DialogFooter>
              <Button onClick={close} disabled={busy}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" disabled={busy || !form.title.trim()}>
                Save changes
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RemoveDocumentsDialog() {
  const liveIds = useDocDialogs((s) => s.removeIds);
  const close = useDocDialogs((s) => s.close);
  const byId = useLibrary((s) => s.byId);
  const [busy, setBusy] = useState(false);
  // Freeze the payload while the dialog fades out: the documents are gone from the library by then.
  const view = useExitValue(liveIds.length ? { ids: liveIds, docs: liveIds.map((i) => byId[i]).filter(Boolean) } : null);
  if (!view) return null;
  const { ids, docs } = view;
  const annotations = docs.reduce((n, d) => n + d.highlightCount, 0);
  const single = docs.length === 1 ? docs[0] : null;
  const mobile = isMobile();

  return (
    <Dialog open={liveIds.length > 0} onOpenChange={(o) => !o && !busy && close()}>
      <DialogContent
        title={single ? `Remove “${single.title}” and its file?` : `Remove ${docs.length} books and their files?`}
        onCloseAutoFocus={returnFocusTo(ids)}
      >
        <div className="space-y-4 text-[13px]">
          <p className="text-muted">
            {single ? "It" : "They"} will be removed from your library together with{" "}
            {annotations ? `${annotations} highlight${annotations === 1 ? "" : "s"}, ` : ""}bookmarks and reading progress. Notes are kept
            as standalone notes.
          </p>
          <p className="flex items-center gap-2 text-[13px] text-warning">
            <TriangleExclamationPoint className="size-4 shrink-0" />
            {mobile
              ? "BookShelf deletes its stored copies. Your original files stay on your device."
              : "Your files move to the Recycle Bin, where you can restore them."}
          </p>
        </div>
        <DialogFooter>
          <Button className="max-md:min-h-11" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="danger"
            className="max-md:min-h-11"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                if (await removeDocumentsAndFiles(ids)) close();
              } finally {
                setBusy(false);
              }
            }}
          >
            {mobile ? "Remove and delete copies" : "Remove and move files to the Recycle Bin"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DocumentDialogs() {
  return (
    <>
      <EditDocumentDialog />
      <RemoveDocumentsDialog />
    </>
  );
}
