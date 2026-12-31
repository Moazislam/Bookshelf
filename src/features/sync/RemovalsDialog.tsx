import { useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogContent, DialogFooter, Spinner } from "@/components/ui";
import { errorMessage } from "@/services/api";
import { useSync } from "@/stores/sync";
import { summarizeTitles } from "./helpers";

export function RemovalsDialog() {
  const preview = useSync((s) => (s.preview?.kind === "removals" ? s.preview : null));
  const peer = useSync((s) => (preview ? s.status?.peers.find((p) => p.deviceId === preview.deviceId) : undefined));
  const closePreview = useSync((s) => s.closePreview);
  const openPreview = useSync((s) => s.openPreview);
  const approve = useSync((s) => s.approve);
  const keepBooks = useSync((s) => s.keepBooks);
  const [busy, setBusy] = useState<"remove" | "keep" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const keepButtonRef = useRef<HTMLButtonElement>(null);

  const data = preview?.data ?? null;
  const peerName = peer?.name ?? "Your other device";
  const count = data?.removedCount ?? peer?.removals ?? 0;

  useEffect(() => {
    if (preview && data) {
      keepButtonRef.current?.focus();
    }
  }, [preview, data]);

  const runAction = async (kind: "remove" | "keep") => {
    if (!preview) return;
    setBusy(kind);
    setActionError(null);
    try {
      if (kind === "remove") await approve(preview.deviceId);
      else await keepBooks(preview.deviceId);
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const { shown, more } = data ? summarizeTitles(data.booksRemoved, data.removedCount) : { shown: [], more: 0 };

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
      <DialogContent
        title="Remove books?"
        onOpenAutoFocus={(e) => {
          if (data) {
            e.preventDefault();
            keepButtonRef.current?.focus();
          }
        }}
      >
        {preview?.loading ? (
          <div role="status" aria-live="polite" className="flex items-center gap-3 py-6 text-[13px] text-muted">
            <Spinner className="size-4" /> Checking removed books…
          </div>
        ) : preview?.error ? (
          <div className="space-y-4">
            <p role="alert" className="text-[13px] text-danger">
              {preview.error}
            </p>
            <DialogFooter>
              <Button onClick={closePreview}>Close</Button>
              <Button variant="primary" onClick={() => void openPreview(preview.deviceId, "removals")}>
                Try again
              </Button>
            </DialogFooter>
          </div>
        ) : data ? (
          <div className="space-y-4">
            <p className="text-[14px] font-medium">
              <bdi dir="auto">{peerName}</bdi> removed {count} {count === 1 ? "book" : "books"}. Remove them here too?
            </p>

            {shown.length > 0 && (
              <ul className="list-disc space-y-0.5 rounded-xl border border-border bg-bg-subtle py-3 pe-3.5 ps-8 text-[13px] text-muted">
                {shown.map((title, index) => (
                  <li key={`${title}-${index}`} className="break-words">
                    <bdi dir="auto">{title}</bdi>
                  </li>
                ))}
                {more > 0 && <li className="list-none -ms-5 pt-0.5 text-[12px] text-subtle">and {more} more</li>}
              </ul>
            )}

            <div className="space-y-1 text-[13px] text-muted">
              <p>The original files stay on this device.</p>
              <p>
                If you keep them, they will come back on <bdi dir="auto">{peerName}</bdi>.
              </p>
            </div>

            {actionError && (
              <p role="alert" className="text-[13px] text-danger">
                {actionError}
              </p>
            )}

            <DialogFooter>
              <Button ref={keepButtonRef} disabled={busy !== null} onClick={() => void runAction("keep")}>
                {busy === "keep" && <Spinner className="size-3.5" />} Keep books
              </Button>
              <Button variant="danger" disabled={busy !== null} onClick={() => void runAction("remove")}>
                {busy === "remove" && <Spinner className="size-3.5" />} Remove books
              </Button>
            </DialogFooter>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
