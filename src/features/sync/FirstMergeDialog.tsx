import { useState } from "react";
import { toast } from "sonner";
import { Button, Dialog, DialogContent, DialogFooter, Spinner } from "@/components/ui";
import { ask } from "@/components/ui/ConfirmDialog";
import { errorMessage } from "@/services/api";
import type { MergeBackup } from "@/services/sync";
import { useSync } from "@/stores/sync";
import { formatDate } from "@/utils";
import { isPhonePlatform, summarizeTitles } from "./helpers";

export async function confirmAndUndoMerge(
  backup: Pick<MergeBackup, "id" | "peerName" | "createdAt">,
  undoMerge: (backupId: string) => Promise<unknown>,
): Promise<boolean> {
  const ok = await ask(
    `This restores your library to how it was before combining on ${formatDate(backup.createdAt)} and disconnects ${backup.peerName} so the changes don't return. Changes made since then will be lost, though BookShelf saves a copy of your current library first.`,
    {
      title: `Undo combining with ${backup.peerName}?`,
      okLabel: "Undo combine",
      danger: true,
    },
  );
  if (!ok) return false;
  try {
    await undoMerge(backup.id);
    toast(`Combined library undone`, { description: `${backup.peerName} was disconnected.` });
    return true;
  } catch (e) {
    toast.error("Could not undo combine", { description: errorMessage(e) });
    return false;
  }
}

function TitleList({ heading, items, total }: { heading: string; items: readonly string[]; total: number }) {
  const { shown, more } = summarizeTitles(items, total);
  return (
    <div className="space-y-1">
      <div className="text-[13px] font-medium text-fg">{heading}</div>
      {shown.length > 0 && (
        <ul className="list-disc space-y-0.5 ps-5 text-[13px] text-muted">
          {shown.map((title, index) => (
            <li key={`${title}-${index}`} className="break-words">
              <bdi dir="auto">{title}</bdi>
            </li>
          ))}
          {more > 0 && <li className="list-none -ms-5 pt-0.5 text-[12px] text-subtle">and {more} more</li>}
        </ul>
      )}
    </div>
  );
}

export function FirstMergeDialog() {
  const status = useSync((s) => s.status);
  const preview = useSync((s) => (s.preview?.kind === "firstMerge" ? s.preview : null));
  const peer = useSync((s) => (preview ? s.status?.peers.find((p) => p.deviceId === preview.deviceId) : undefined));
  const closePreview = useSync((s) => s.closePreview);
  const openPreview = useSync((s) => s.openPreview);
  const approve = useSync((s) => s.approve);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [combineHere, setCombineHere] = useState(false);

  const data = preview?.data ?? null;
  const peerName = peer?.name ?? "your other device";
  const isPc = Boolean(status?.supportsListening);
  const peerIsPhone = Boolean(peer && isPhonePlatform(peer.platform));
  const peerPreview = data?.peerPreview ?? null;
  const waitForPhone = Boolean(isPc && peerIsPhone && data && data.removedCount === 0 && !combineHere && peerPreview !== null);

  const handleClose = () => {
    setActionError(null);
    setCombineHere(false);
    closePreview();
  };

  const handleApprove = async () => {
    if (!preview) return;
    setBusy(true);
    setActionError(null);
    try {
      await approve(preview.deviceId);
      setCombineHere(false);
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const thisLabel = isPc ? "This computer" : "This phone";
  const hasChanges =
    data !== null &&
    (data.addedCount > 0 ||
      data.booksMatched > 0 ||
      data.removedCount > 0 ||
      data.tagsMergedCount > 0 ||
      (peerPreview?.added ?? 0) > 0 ||
      (peerPreview?.removed ?? 0) > 0);

  return (
    <Dialog
      open={Boolean(preview)}
      onOpenChange={(open) => {
        if (!open && !busy) handleClose();
      }}
    >
      <DialogContent title={waitForPhone ? `Connected to ${peerName}` : `Combine libraries with ${peerName}`}>
        {preview?.loading ? (
          <div role="status" aria-live="polite" className="flex items-center gap-3 py-6 text-[13px] text-muted">
            <Spinner className="size-4" /> Checking what will change…
          </div>
        ) : preview?.error ? (
          <div className="space-y-4">
            <p role="alert" className="text-[13px] text-danger">
              {preview.error}
            </p>
            <DialogFooter>
              <Button onClick={handleClose}>Not now</Button>
              <Button variant="primary" onClick={() => void openPreview(preview.deviceId, "firstMerge")}>
                Try again
              </Button>
            </DialogFooter>
          </div>
        ) : data && waitForPhone ? (
          <div className="space-y-4">
            <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-xl border border-border bg-bg-subtle p-4">
              <Spinner className="size-4 shrink-0 text-accent" />
              <div className="min-w-0 text-[13px]">
                <p className="font-medium text-fg">Finish on your phone.</p>
                <p className="mt-0.5 text-muted">
                  Tap Combine libraries on <bdi dir="auto">{peerName}</bdi>. Both devices save a copy first.
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setCombineHere(true)}>
                Combine from here
              </Button>
              <Button onClick={handleClose}>Close</Button>
            </DialogFooter>
          </div>
        ) : data ? (
          <div className="space-y-4">
            <p className="text-[13px] text-muted">
              {peerPreview
                ? "Here is what will happen on both devices before anything changes:"
                : "Here is what will happen on this device before anything changes:"}
            </p>

            {hasChanges ? (
              <div className="space-y-3 rounded-xl border border-border bg-bg-subtle p-3.5">
                {peerPreview && (
                  <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 border-b border-border pb-3 text-[13px]">
                    <dt className="text-muted">{thisLabel}</dt>
                    <dd className="font-medium tabular-nums text-fg">
                      {data.addedCount} {data.addedCount === 1 ? "book" : "books"} added
                    </dd>
                    <dt className="truncate text-muted">
                      <bdi dir="auto">{peerName}</bdi>
                    </dt>
                    <dd className="font-medium tabular-nums text-fg">
                      {peerPreview.added} {peerPreview.added === 1 ? "book" : "books"} added
                    </dd>
                    {data.booksMatched > 0 && (
                      <>
                        <dt className="text-muted">On both</dt>
                        <dd className="font-medium tabular-nums text-fg">
                          {data.booksMatched} {data.booksMatched === 1 ? "book" : "books"}
                        </dd>
                      </>
                    )}
                  </dl>
                )}

                {data.addedCount > 0 && (
                  <TitleList
                    heading={`${data.addedCount} ${data.addedCount === 1 ? "book" : "books"} will be added`}
                    items={data.booksAdded}
                    total={data.addedCount}
                  />
                )}
                {!peerPreview && data.booksMatched > 0 && (
                  <div className="text-[13px] font-medium text-fg">
                    {data.booksMatched} {data.booksMatched === 1 ? "book is" : "books are"} on both devices
                  </div>
                )}
                {data.removedCount > 0 && (
                  <TitleList
                    heading={`${data.removedCount} ${data.removedCount === 1 ? "book" : "books"} will be removed`}
                    items={data.booksRemoved}
                    total={data.removedCount}
                  />
                )}
                {peerPreview && peerPreview.removed > 0 && (
                  <p className="text-[13px] text-muted">
                    <bdi dir="auto">{peerName}</bdi> would also remove {peerPreview.removed} {peerPreview.removed === 1 ? "book" : "books"},
                    so it will still ask before removing anything there.
                  </p>
                )}
                {data.tagsMergedCount > 0 && (
                  <TitleList
                    heading={`${data.tagsMergedCount} ${data.tagsMergedCount === 1 ? "tag" : "tags"} will be combined`}
                    items={data.tagsMerged}
                    total={data.tagsMergedCount}
                  />
                )}
              </div>
            ) : (
              <p className="rounded-xl border border-border bg-bg-subtle p-3.5 text-[13px] text-muted">
                Nothing will change on this device.
              </p>
            )}

            <div className="space-y-1 text-[13px] text-muted">
              <p>{peerPreview ? "Both devices save a copy first." : "BookShelf saves a copy of your library first."}</p>
              {!peerPreview && <p>Each device asks for its own library.</p>}
            </div>

            {actionError && (
              <p role="alert" className="text-[13px] text-danger">
                {actionError}
              </p>
            )}

            <DialogFooter>
              <Button disabled={busy} onClick={handleClose}>
                Not now
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => void handleApprove()}>
                {busy && <Spinner className="size-3.5" />} Combine libraries
              </Button>
            </DialogFooter>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function MergeCompletedDialog() {
  const event = useSync((s) => s.mergeCompleted);
  const dismiss = useSync((s) => s.dismissMergeCompleted);
  const undoMerge = useSync((s) => s.undoMerge);
  const [undoing, setUndoing] = useState(false);

  if (!event) return null;

  const summary =
    event.booksAdded > 0
      ? `${event.booksAdded} ${event.booksAdded === 1 ? "book" : "books"} added here.`
      : "Your libraries are now combined.";

  const handleUndo = async () => {
    setUndoing(true);
    try {
      await confirmAndUndoMerge({ id: event.backupId, peerName: event.peerName, createdAt: Date.now() }, undoMerge);
    } finally {
      setUndoing(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !undoing && dismiss()}>
      <DialogContent title="Libraries combined">
        <div className="space-y-4">
          <div className="space-y-1 text-[13px]">
            <p className="font-medium text-fg">{summary}</p>
            <p className="text-muted">
              Combined with <bdi dir="auto">{event.peerName}</bdi>. You can undo this from Settings &gt; Devices for 7 days.
            </p>
          </div>
          <DialogFooter>
            <Button disabled={undoing} onClick={() => void handleUndo()}>
              {undoing && <Spinner className="size-3.5" />} Undo
            </Button>
            <Button variant="primary" disabled={undoing} onClick={dismiss}>
              Done
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
