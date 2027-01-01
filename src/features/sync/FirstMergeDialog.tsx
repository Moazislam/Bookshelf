import { useState } from "react";
import { Button, Dialog, DialogContent, DialogFooter, Spinner } from "@/components/ui";
import { errorMessage } from "@/services/api";
import { useSync } from "@/stores/sync";
import { summarizeTitles } from "./helpers";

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
  const preview = useSync((s) => (s.preview?.kind === "firstMerge" ? s.preview : null));
  const peer = useSync((s) => (preview ? s.status?.peers.find((p) => p.deviceId === preview.deviceId) : undefined));
  const closePreview = useSync((s) => s.closePreview);
  const openPreview = useSync((s) => s.openPreview);
  const approve = useSync((s) => s.approve);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const data = preview?.data ?? null;
  const peerName = peer?.name ?? "your other device";

  const handleApprove = async () => {
    if (!preview) return;
    setBusy(true);
    setActionError(null);
    try {
      await approve(preview.deviceId);
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const hasChanges = data !== null && (data.addedCount > 0 || data.booksMatched > 0 || data.removedCount > 0 || data.tagsMergedCount > 0);

  return (
    <Dialog
      open={Boolean(preview)}
      onOpenChange={(open) => {
        if (!open && !busy) {
          setActionError(null);
          closePreview();
        }
      }}
    >
      <DialogContent title={`Combine libraries with ${peerName}`}>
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
              <Button onClick={closePreview}>Not now</Button>
              <Button variant="primary" onClick={() => void openPreview(preview.deviceId, "firstMerge")}>
                Try again
              </Button>
            </DialogFooter>
          </div>
        ) : data ? (
          <div className="space-y-4">
            <p className="text-[13px] text-muted">Here is what will happen on this device before anything changes:</p>

            {hasChanges ? (
              <div className="space-y-3 rounded-xl border border-border bg-bg-subtle p-3.5">
                {data.addedCount > 0 && (
                  <TitleList
                    heading={`${data.addedCount} ${data.addedCount === 1 ? "book" : "books"} will be added`}
                    items={data.booksAdded}
                    total={data.addedCount}
                  />
                )}
                {data.booksMatched > 0 && (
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
              <p>BookShelf saves a copy of your library first.</p>
              <p>Each device asks for its own library.</p>
            </div>

            {actionError && (
              <p role="alert" className="text-[13px] text-danger">
                {actionError}
              </p>
            )}

            <DialogFooter>
              <Button disabled={busy} onClick={closePreview}>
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
